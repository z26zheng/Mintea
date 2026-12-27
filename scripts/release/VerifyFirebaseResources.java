import com.android.aapt.ConfigurationOuterClass.Configuration;
import com.android.aapt.Resources.ResourceTable;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.Map;
import java.util.zip.ZipFile;

// Parse the AAB's compiled base resource table using bundletool's AAPT schema.
class VerifyFirebaseResources {
    public static void main(String[] args) {
        try (var expected = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8))) {
            var resources = Map.of(
                "gcm_defaultSenderId", expected.readLine(),
                "project_id", expected.readLine(),
                "google_app_id", expected.readLine(),
                "google_api_key", expected.readLine()
            );
            verify(Path.of(args[0]), args[1], resources);
        } catch (Exception error) {
            System.err.println("The AAB must contain Firebase resources matching the approved Android configuration.");
            System.exit(1);
        }
    }

    private static void verify(Path bundle, String packageName, Map<String, String> expected) throws Exception {
        var matched = new HashSet<String>();
        try (var zip = new ZipFile(bundle.toFile());
             InputStream bytes = zip.getInputStream(zip.getEntry("base/resources.pb"))) {
            var table = ResourceTable.parseFrom(bytes);
            for (var resourcePackage : table.getPackageList()) {
                if (!packageName.equals(resourcePackage.getPackageName())) continue;
                for (var type : resourcePackage.getTypeList()) {
                    if (!"string".equals(type.getName())) continue;
                    for (var entry : type.getEntryList()) {
                        String name = entry.getName();
                        if (!expected.containsKey(name)) continue;
                        var values = entry.getConfigValueList();
                        if (!matched.add(name) || values.size() != 1) throw new IllegalArgumentException();
                        var value = values.getFirst();
                        var item = value.getValue().getItem();
                        if (!Configuration.getDefaultInstance().equals(value.getConfig()) || !item.hasStr()) {
                            throw new IllegalArgumentException();
                        }
                        String text = item.getStr().getValue();
                        if ("google_api_key".equals(name)) {
                            var digest = MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
                            text = HexFormat.of().formatHex(digest);
                        }
                        if (!expected.get(name).equals(text)) throw new IllegalArgumentException();
                    }
                }
            }
        }
        if (!matched.equals(expected.keySet())) throw new IllegalArgumentException();
    }
}
