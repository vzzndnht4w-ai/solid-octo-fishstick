package com.wemoney.preview;

import static org.junit.Assert.*;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import org.junit.Test;

public final class NativeSessionStoreTest {
    private static final String SYNTHETIC = "{\"access_token\":\"not-a-real-session-test-Ж\"}";

    private static final class Memory {
        SecretKey key;
        byte[] sealed;
        boolean rejectKeyErase;
        final List<String> erased = new ArrayList<>();
        NativeSessionStore fixture() {
            return new NativeSessionStore(new NativeSessionStore.Keys() {
                public SecretKey read() { return key; }
                public SecretKey create() throws GeneralSecurityException {
                    KeyGenerator generator = KeyGenerator.getInstance("AES");
                    generator.init(256);
                    return key = generator.generateKey();
                }
                public void erase() throws IOException {
                    erased.add("key");
                    if (rejectKeyErase) throw new IOException("test");
                    key = null;
                }
            }, new NativeSessionStore.Blob() {
                public byte[] read() { return sealed; }
                public void replace(byte[] value) { sealed = value; }
                public void erase() { erased.add("blob"); sealed = null; }
            });
        }
    }

    @Test public void sessionRoundTripUsesFreshAuthenticatedEncryption() throws Exception {
        Memory mem = new Memory();
        NativeSessionStore store = mem.fixture();
        assertNull(store.read());
        store.write(SYNTHETIC);
        assertEquals(SYNTHETIC, mem.fixture().read());
        assertFalse(new String(mem.sealed, StandardCharsets.ISO_8859_1).contains(SYNTHETIC));
        byte[] first = mem.sealed.clone();
        store.write(SYNTHETIC);
        assertFalse(Arrays.equals(first, mem.sealed));
        mem.sealed[mem.sealed.length - 1] ^= 1;
        assertThrows(GeneralSecurityException.class, store::read);
    }

    @Test public void clearRemovesKeyBeforeBlobAndRestoredCiphertextCannotBeRead() throws Exception {
        Memory mem = new Memory();
        NativeSessionStore store = mem.fixture();
        store.write(SYNTHETIC);
        byte[] old = mem.sealed.clone();
        store.clear();
        assertEquals(Arrays.asList("key", "blob"), mem.erased);
        assertNull(store.read());
        assertNull(mem.key);
        mem.sealed = old;
        assertThrows(GeneralSecurityException.class, store::read);
        store.write(SYNTHETIC);
        assertEquals(SYNTHETIC, store.read());
        assertFalse(Arrays.equals(old, mem.sealed));
    }

    @Test public void blobIsStillRemovedWhenPlatformCannotEraseTheKey() throws Exception {
        Memory mem = new Memory();
        NativeSessionStore store = mem.fixture();
        store.write(SYNTHETIC);
        mem.rejectKeyErase = true;
        assertThrows(IOException.class, store::clear);
        assertEquals(Arrays.asList("key", "blob"), mem.erased);
        assertNull(store.read());
    }

    @Test public void invalidPayloadsDoNotOverwriteTheLastValidEncryptedRecord() throws Exception {
        Memory mem = new Memory();
        NativeSessionStore store = mem.fixture();
        store.write(SYNTHETIC);
        assertThrows(IOException.class, () -> store.write(""));
        assertThrows(IOException.class, () -> store.write(new String(new char[64 * 1024]).replace('\0', 'Ж')));
        assertEquals(SYNTHETIC, store.read());
        mem.sealed = new byte[NativeSessionStore.MAX_FILE_BYTES + 1];
        assertThrows(GeneralSecurityException.class, store::read);
    }
}
