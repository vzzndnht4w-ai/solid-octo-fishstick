package com.wemoney.preview;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Opaque session data. The platform supplies the key and an atomic no-backup blob. */
final class NativeSessionStore {
    static final int MAX_BYTES = 64 * 1024;
    private static final int VERSION = 1;
    private static final int IV_BYTES = 12;
    private static final int TAG_BYTES = 16;
    static final int MAX_FILE_BYTES = 1 + IV_BYTES + MAX_BYTES + TAG_BYTES;
    private static final byte[] AAD = "WeMoney.Android.Session.v1".getBytes(StandardCharsets.UTF_8);

    interface Keys {
        SecretKey read() throws IOException, GeneralSecurityException;
        SecretKey create() throws IOException, GeneralSecurityException;
        void erase() throws IOException, GeneralSecurityException;
    }

    interface Blob {
        byte[] read() throws IOException;
        void replace(byte[] value) throws IOException;
        void erase() throws IOException;
    }

    private final Keys keys;
    private final Blob blob;

    NativeSessionStore(Keys keys, Blob blob) {
        this.keys = keys;
        this.blob = blob;
    }

    String read() throws IOException, GeneralSecurityException {
        SecretKey key = keys.read();
        byte[] sealed = blob.read();
        if (sealed == null) return null;
        if (key == null || sealed.length <= 1 + IV_BYTES + TAG_BYTES
            || sealed.length > MAX_FILE_BYTES || sealed[0] != VERSION) {
            throw new GeneralSecurityException("Invalid encrypted session");
        }
        byte[] iv = Arrays.copyOfRange(sealed, 1, 1 + IV_BYTES);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BYTES * 8, iv));
        cipher.updateAAD(AAD);
        byte[] clear = cipher.doFinal(sealed, 1 + IV_BYTES, sealed.length - 1 - IV_BYTES);
        try {
            return new String(clear, StandardCharsets.UTF_8);
        } finally {
            Arrays.fill(clear, (byte) 0);
        }
    }

    void write(String value) throws IOException, GeneralSecurityException {
        if (value == null || value.isEmpty() || value.length() > MAX_BYTES) {
            throw new IOException("Invalid session size");
        }
        byte[] clear = value.getBytes(StandardCharsets.UTF_8);
        try {
            if (clear.length > MAX_BYTES) throw new IOException("Invalid session size");

            SecretKey key = keys.read();
            if (key == null) key = keys.create();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key); // The provider generates a new IV each write.
            cipher.updateAAD(AAD);
            byte[] iv = cipher.getIV();
            if (iv.length != IV_BYTES) throw new GeneralSecurityException("Invalid GCM nonce");
            byte[] encrypted = cipher.doFinal(clear);
            blob.replace(ByteBuffer.allocate(1 + IV_BYTES + encrypted.length)
                .put((byte) VERSION).put(iv).put(encrypted).array());
        } finally {
            Arrays.fill(clear, (byte) 0);
        }
    }

    void clear() throws IOException, GeneralSecurityException {
        try {
            // Erase the key first so any interrupted deletion leaves only unreadable bytes.
            keys.erase();
        } finally {
            // Try ciphertext removal even when the Keystore reports a failure.
            blob.erase();
        }
    }
}
