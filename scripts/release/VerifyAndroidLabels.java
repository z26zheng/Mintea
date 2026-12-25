import com.android.aapt.ConfigurationOuterClass.Configuration;
import com.android.aapt.Resources.Entry;
import com.android.aapt.Resources.Item;
import com.android.aapt.Resources.ResourceTable;
import com.android.aapt.Resources.XmlAttribute;
import com.android.aapt.Resources.XmlElement;
import com.android.aapt.Resources.XmlNode;

import java.io.IOException;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Stream;
import java.util.zip.ZipFile;

// Read the compiled manifest and resources using the AAPT schema in bundletool.
class VerifyAndroidLabels {
    private static final String ANDROID = "http://schemas.android.com/apk/res/android";

    public static void main(String[] args) {
        try (var bundle = new ZipFile(args[0])) {
            verify(bundle, args[1], args[2]);
        } catch (Exception error) {
            System.err.println("The AAB must use the Mintea application and launcher labels in every configuration.");
            System.exit(1);
        }
    }

    private static void verify(ZipFile bundle, String packageName, String appName) throws IOException {
        try (var bytes = bundle.getInputStream(bundle.getEntry("base/manifest/AndroidManifest.xml"))) {
            var application = children(XmlNode.parseFrom(bytes).getElement(), "application").findFirst().orElseThrow();
            var resources = new HashSet<Integer>();
            verifyLabel(attribute(application, "label").orElseThrow(), appName, resources);

            var activities = children(application, "activity").toList();
            for (var component : Stream.concat(activities.stream(), children(application, "activity-alias")).toList()) {
                var filters = children(component, "intent-filter").filter(VerifyAndroidLabels::isLauncher).toList();
                if (filters.isEmpty()) continue;

                var label = attribute(component, "label");
                if (label.isEmpty() && component.getName().equals("activity-alias")) {
                    String target = componentName(component, "targetActivity", packageName);
                    var activity = activities.stream().filter(entry -> componentName(entry, "name", packageName).equals(target))
                        .findFirst().orElseThrow();
                    label = attribute(activity, "label");
                }
                label.ifPresent(value -> verifyLabel(value, appName, resources));
                for (var filter : filters) {
                    attribute(filter, "label").ifPresent(value -> verifyLabel(value, appName, resources));
                }
            }

            if (!resources.isEmpty()) {
                var entries = strings(bundle, packageName);
                var verified = new HashSet<Integer>();
                for (int id : resources) {
                    verifyString(id, appName, entries, new HashSet<>(), verified);
                }
            }
        }
    }

    private static Stream<XmlElement> children(XmlElement element, String name) {
        return element.getChildList().stream().filter(XmlNode::hasElement).map(XmlNode::getElement)
            .filter(child -> child.getNamespaceUri().isEmpty() && child.getName().equals(name));
    }

    private static Optional<XmlAttribute> attribute(XmlElement element, String name) {
        return element.getAttributeList().stream()
            .filter(attr -> attr.getNamespaceUri().equals(ANDROID) && attr.getName().equals(name)).findFirst();
    }

    private static boolean hasIntentName(XmlElement filter, String tag, String name) {
        return children(filter, tag).anyMatch(child -> attribute(child, "name").map(VerifyAndroidLabels::text)
            .orElse("").equals(name));
    }

    private static boolean isLauncher(XmlElement filter) {
        return hasIntentName(filter, "action", "android.intent.action.MAIN")
            && hasIntentName(filter, "category", "android.intent.category.LAUNCHER");
    }

    private static String componentName(XmlElement component, String attr, String packageName) {
        String name = text(attribute(component, attr).orElseThrow());
        if (name.startsWith(".")) return packageName + name;
        if (!name.contains(".")) return packageName + "." + name;
        return name;
    }

    private static String text(XmlAttribute attribute) {
        return attribute.hasCompiledItem() ? text(attribute.getCompiledItem()) : attribute.getValue();
    }

    private static String text(Item item) {
        if (item.hasStr()) return item.getStr().getValue();
        if (item.hasStyledStr()) return item.getStyledStr().getValue();
        return "";
    }

    private static void verifyLabel(XmlAttribute label, String appName, Set<Integer> resources) {
        var item = label.getCompiledItem();
        if (item.hasRef()) {
            resources.add(item.getRef().getId());
        } else if (!appName.equals(text(label))) {
            throw new IllegalArgumentException();
        }
    }

    private static Map<Integer, Entry> strings(ZipFile bundle, String packageName) throws IOException {
        var strings = new HashMap<Integer, Entry>();
        try (var bytes = bundle.getInputStream(bundle.getEntry("base/resources.pb"))) {
            for (var resourcePackage : ResourceTable.parseFrom(bytes).getPackageList()) {
                if (!resourcePackage.getPackageName().equals(packageName)) continue;
                for (var type : resourcePackage.getTypeList()) {
                    if (!type.getName().equals("string")) continue;
                    for (var entry : type.getEntryList()) {
                        int id = (resourcePackage.getPackageId().getId() << 24)
                            | (type.getTypeId().getId() << 16) | entry.getEntryId().getId();
                        if (strings.putIfAbsent(id, entry) != null) throw new IllegalArgumentException();
                    }
                }
            }
        }
        return strings;
    }

    private static void verifyString(int id, String appName, Map<Integer, Entry> entries,
                                     Set<Integer> path, Set<Integer> verified) {
        if (verified.contains(id)) return;
        var entry = entries.get(id);
        if (entry == null || !path.add(id)) throw new IllegalArgumentException();
        int defaults = 0;
        for (var value : entry.getConfigValueList()) {
            if (value.getConfig().equals(Configuration.getDefaultInstance())) defaults++;
            var item = value.getValue().getItem();
            if (item.hasRef()) {
                verifyString(item.getRef().getId(), appName, entries, path, verified);
            } else if (!appName.equals(text(item))) {
                throw new IllegalArgumentException();
            }
        }
        if (defaults != 1) throw new IllegalArgumentException();
        path.remove(id);
        verified.add(id);
    }
}
