package com.wemoney.preview;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.security.Key;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

@CapacitorPlugin(name = "WeMoneyAuth")
public final class WeNativeAuthPlugin extends Plugin {
    static final String NAME = "WeMoneyAuth";
    private static final String STORE = "AndroidKeyStore";
    private static final String KEY = "we-money-native-session-v1";
    private static final String FILE = "we-money-native-session.v1";
    // One queue across bridge and Activity instances. AtomicFile does not provide locking.
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private static final AtomicBoolean EMAIL_RETURN = new AtomicBoolean();

    @PluginMethod
    public void readSession(PluginCall call) {
        run(call, store -> {
            String value = store.read();
            JSObject result = new JSObject();
            if (value != null) result.put("value", value);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void writeSession(PluginCall call) {
        String value = call.getString("value");
        if (value == null || value.isEmpty() || value.length() > NativeSessionStore.MAX_BYTES) {
            call.reject("Secure session storage is unavailable.", "SECURE_SESSION_UNAVAILABLE");
            return;
        }
        run(call, store -> { store.write(value); call.resolve(); });
    }

    @PluginMethod
    public void clearSession(PluginCall call) {
        run(call, store -> { store.clear(); call.resolve(); });
    }

    @PluginMethod
    public void consumeEmailReturn(PluginCall call) {
        call.resolve(new JSObject().put("received", EMAIL_RETURN.getAndSet(false)));
    }

    static void markEmailReturn() {
        EMAIL_RETURN.set(true);
    }

    void announceEmailReturn() {
        notifyListeners("emailReturn", new JSObject());
    }

    private interface Operation {
        void run(NativeSessionStore store) throws IOException, GeneralSecurityException;
    }

    private void run(PluginCall call, Operation operation) {
        Context context = getContext().getApplicationContext();
        IO.execute(() -> {
            try {
                File dir = context.getNoBackupFilesDir();
                if (dir == null || !dir.isDirectory()) throw new IOException("No secure storage directory");
                operation.run(new NativeSessionStore(new AndroidKeys(), new AtomicBlob(new File(dir, FILE))));
            } catch (IOException | GeneralSecurityException | RuntimeException error) {
                // Do not leak credentials, cipher text, file paths or Keystore details to logs/JS.
                call.reject("Secure session storage is unavailable.", "SECURE_SESSION_UNAVAILABLE");
            }
        });
    }

    private static final class AndroidKeys implements NativeSessionStore.Keys {
        private KeyStore keyStore() throws IOException, GeneralSecurityException {
            KeyStore store = KeyStore.getInstance(STORE);
            store.load(null);
            return store;
        }

        @Override public SecretKey read() throws IOException, GeneralSecurityException {
            Key key = keyStore().getKey(KEY, null);
            if (key == null) return null;
            if (!(key instanceof SecretKey)) throw new GeneralSecurityException("Invalid session key");
            return (SecretKey) key;
        }

        @Override public SecretKey create() throws GeneralSecurityException {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE);
            generator.init(new KeyGenParameterSpec.Builder(KEY,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build());
            return generator.generateKey();
        }

        @Override public void erase() throws IOException, GeneralSecurityException {
            KeyStore store = keyStore();
            store.deleteEntry(KEY);
            if (store.containsAlias(KEY)) throw new GeneralSecurityException("Session key was not removed");
        }
    }

    private static final class AtomicBlob implements NativeSessionStore.Blob {
        private final File path;
        private final AtomicFile file;

        AtomicBlob(File path) {
            this.path = path;
            file = new AtomicFile(path);
        }

        @Override public byte[] read() throws IOException {
            try (FileInputStream in = file.openRead()) {
                ByteArrayOutputStream result = new ByteArrayOutputStream();
                byte[] chunk = new byte[4096];
                for (int count; (count = in.read(chunk)) != -1;) {
                    if (result.size() + count > NativeSessionStore.MAX_FILE_BYTES) {
                        throw new IOException("Invalid encrypted session size");
                    }
                    result.write(chunk, 0, count);
                }
                return result.toByteArray();
            } catch (FileNotFoundException error) {
                if (exists()) throw error;
                return null;
            }
        }

        @Override public void replace(byte[] value) throws IOException {
            FileOutputStream out = file.startWrite();
            try {
                out.write(value);
                out.getFD().sync();
            } catch (IOException | RuntimeException error) {
                file.failWrite(out);
                throw error;
            }
            file.finishWrite(out);
            if (!Arrays.equals(value, read())) throw new IOException("Session write not confirmed");
        }

        @Override public void erase() throws IOException {
            file.delete();
            if (exists()) throw new IOException("Encrypted session file was not removed");
        }

        private boolean exists() {
            return path.exists() || new File(path + ".new").exists() || new File(path + ".bak").exists();
        }
    }
}
