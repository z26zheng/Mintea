import com.android.aapt.ConfigurationOuterClass.Configuration;
import com.android.aapt.Resources.ResourceTable;
import com.android.aapt.Resources.XmlAttribute;
import com.android.aapt.Resources.XmlElement;
import com.android.aapt.Resources.XmlNode;

import java.io.IOException;
import java.util.List;
import java.util.zip.ZipFile;

// The manifest dump verifies component settings. Resolve the actual compiled
// resource ID too, since app resources can replace SDK resources during a build.
class VerifyPlaidFilePaths {
    private static final String ANDROID = "http://schemas.android.com/apk/res/android";
    private static final String PROVIDER = "com.plaid.internal.webview.PlaidFileProvider";

    public static void main(String[] args) {
        try (var zip = new ZipFile(args[0])) {
            var manifest = readXml(zip, "base/manifest/AndroidManifest.xml");
            var app = only(elements(manifest).stream().filter(e -> named(e, "application")).toList());
            var provider = only(elements(app).stream().filter(e -> named(e, "provider"))
                .filter(e -> PROVIDER.equals(text(attribute(e, ANDROID, "name")))).toList());
            var metadata = only(elements(provider));
            var ref = attribute(metadata, ANDROID, "resource").getCompiledItem();
            require(named(metadata, "meta-data") && ref.hasRef() && ref.getRef().getId() != 0);
            verifyResource(zip, args[1], ref.getRef().getId());
        } catch (Exception error) {
            System.err.println("Expected the packaged Plaid provider to share only its image cache.");
            System.exit(1);
        }
    }

    private static void verifyResource(ZipFile zip, String packageName, int resourceId) throws IOException {
        boolean found = false;
        try (var bytes = zip.getInputStream(zip.getEntry("base/resources.pb"))) {
            for (var pkg : ResourceTable.parseFrom(bytes).getPackageList()) {
                if (!pkg.getPackageName().equals(packageName)) continue;
                for (var type : pkg.getTypeList()) {
                    if (!type.getName().equals("xml")) continue;
                    for (var entry : type.getEntryList()) {
                        int id = (pkg.getPackageId().getId() << 24) | (type.getTypeId().getId() << 16)
                            | entry.getEntryId().getId();
                        if (id != resourceId) continue;
                        require(!found && entry.getName().equals("plaid_file_paths"));
                        found = true;
                        var value = only(entry.getConfigValueList());
                        var item = value.getValue().getItem();
                        require(value.getConfig().equals(Configuration.getDefaultInstance()) && item.hasFile());
                        var paths = readXml(zip, "base/" + item.getFile().getPath());
                        require(named(paths, "paths") && paths.getAttributeCount() == 0);
                        var cache = only(elements(paths));
                        require(named(cache, "cache-path") && cache.getAttributeCount() == 2 && elements(cache).isEmpty());
                        require("plaid_images".equals(text(attribute(cache, "", "name"))));
                        require("plaid-sdk/images/".equals(text(attribute(cache, "", "path"))));
                    }
                }
            }
        }
        require(found);
    }

    private static XmlElement readXml(ZipFile zip, String path) throws IOException {
        try (var bytes = zip.getInputStream(zip.getEntry(path))) {
            return XmlNode.parseFrom(bytes).getElement();
        }
    }

    private static List<XmlElement> elements(XmlElement element) {
        return element.getChildList().stream().filter(XmlNode::hasElement).map(XmlNode::getElement).toList();
    }

    private static boolean named(XmlElement element, String name) {
        return element.getNamespaceUri().isEmpty() && element.getName().equals(name);
    }

    private static XmlAttribute attribute(XmlElement element, String namespace, String name) {
        return only(element.getAttributeList().stream()
            .filter(a -> a.getNamespaceUri().equals(namespace) && a.getName().equals(name)).toList());
    }

    private static String text(XmlAttribute attribute) {
        return attribute.hasCompiledItem() ? attribute.getCompiledItem().getStr().getValue() : attribute.getValue();
    }

    private static <T> T only(List<T> values) {
        require(values.size() == 1);
        return values.getFirst();
    }

    private static void require(boolean condition) {
        if (!condition) throw new IllegalArgumentException();
    }
}
