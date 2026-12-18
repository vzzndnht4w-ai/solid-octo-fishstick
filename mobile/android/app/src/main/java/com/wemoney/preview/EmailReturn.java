package com.wemoney.preview;

final class EmailReturn {
    private EmailReturn() {}

    static boolean matches(String applicationId, String uri) {
        // Exact token-free indicator only. It never authenticates the person.
        return (applicationId + ".auth://auth/email-confirmed").equals(uri);
    }
}
