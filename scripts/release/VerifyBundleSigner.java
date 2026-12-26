import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Path;
import java.security.CodeSigner;
import java.security.MessageDigest;
import java.security.cert.X509Certificate;
import java.util.HexFormat;
import java.util.Locale;
import java.util.jar.JarFile;
import java.util.regex.Pattern;

// AABs use JAR signing. Verify each payload entry and pin the Play upload cert.
class VerifyBundleSigner {
    private static final Pattern SIGNATURE_METADATA =
        Pattern.compile("^META-INF/(MANIFEST\\.MF|[A-Z0-9_-]+\\.(SF|RSA|DSA|EC))$");

    public static void main(String[] args) {
        try {
            verify(Path.of(args[0]), args[1]);
        } catch (Exception error) {
            System.err.println("The AAB must be fully signed by the approved, current Android upload certificate.");
            System.exit(1);
        }
    }

    private static void verify(Path bundle, String fingerprint) throws Exception {
        int signedEntries = 0;
        try (JarFile jar = new JarFile(bundle.toFile(), true)) {
            for (var entries = jar.entries(); entries.hasMoreElements();) {
                var entry = entries.nextElement();
                if (entry.isDirectory() || SIGNATURE_METADATA.matcher(entry.getName()).matches()) {
                    continue;
                }
                // JarFile verifies digests as bytes are read.
                try (InputStream file = jar.getInputStream(entry)) {
                    file.transferTo(OutputStream.nullOutputStream());
                }
                var signers = entry.getCodeSigners();
                if (signers == null || signers.length != 1 || !matches(signers[0], fingerprint)) {
                    throw new SecurityException();
                }
                signedEntries++;
            }
        }
        if (signedEntries == 0) {
            throw new SecurityException();
        }
    }

    private static boolean matches(CodeSigner signer, String fingerprint) throws Exception {
        var certificate = (X509Certificate) signer.getSignerCertPath().getCertificates().get(0);
        certificate.checkValidity();
        var subject = certificate.getSubjectX500Principal().getName().toLowerCase(Locale.ROOT);
        var digest = MessageDigest.getInstance("SHA-256").digest(certificate.getEncoded());
        return !subject.contains("cn=android debug") && HexFormat.of().formatHex(digest).equals(fingerprint);
    }
}
