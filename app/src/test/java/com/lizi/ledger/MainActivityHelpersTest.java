package com.lizi.ledger;

import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class MainActivityHelpersTest {
    @Test public void normalizesCloudHostNames() {
        assertEquals("aip.baidubce.com", MainActivity.normalizeHost(" AIP.BaiduBce.COM. "));
        assertEquals("sub-domain.example.com", MainActivity.normalizeHost("sub-domain.example.com"));
    }

    @Test public void rejectsInvalidCloudHostNames() {
        assertEquals("", MainActivity.normalizeHost(null));
        assertEquals("", MainActivity.normalizeHost(""));
        assertEquals("", MainActivity.normalizeHost("https://aip.baidubce.com"));
        assertEquals("", MainActivity.normalizeHost("aip.baidubce.com:443"));
        assertEquals("", MainActivity.normalizeHost("localhost"));
        assertEquals("", MainActivity.normalizeHost("-bad.example.com"));
        assertEquals("", MainActivity.normalizeHost("bad-.example.com"));
        assertEquals("", MainActivity.normalizeHost("bad..example.com"));
        assertEquals("", MainActivity.normalizeHost("例子.中国"));
        StringBuilder longHost = new StringBuilder();
        for (int i = 0; i < 32; i++) longHost.append("abcdefgh.");
        assertEquals("", MainActivity.normalizeHost(longHost.toString()));
    }

    @Test public void validatesAiApiKeyInput() {
        assertFalse(MainActivity.isValidAiApiKey(null));
        assertFalse(MainActivity.isValidAiApiKey(""));
        assertFalse(MainActivity.isValidAiApiKey("   "));
        assertFalse(MainActivity.isValidAiApiKey("sk-abc def"));
        assertFalse(MainActivity.isValidAiApiKey("sk-abc\ndef"));
        assertFalse(MainActivity.isValidAiApiKey("sk-中文"));
        assertFalse(MainActivity.isValidAiApiKey("a".repeat(4097)));
        assertTrue(MainActivity.isValidAiApiKey("sk-test_1234567890"));
        assertTrue(MainActivity.isValidAiApiKey("  sk-test_123.AZ-09  "));
        assertTrue(MainActivity.isValidAiApiKey("a".repeat(4096)));
    }

    @Test public void tracksApprovedCloudHostsWithoutDroppingPreviousHost() {
        String list = MainActivity.mergeApprovedCloudHosts("", "api.deepseek.com");
        list = MainActivity.mergeApprovedCloudHosts(list, "ocr.example.com");
        assertEquals("api.deepseek.com,ocr.example.com", list);
        assertTrue(MainActivity.isApprovedCloudHostList(list, "api.deepseek.com"));
        assertTrue(MainActivity.isApprovedCloudHostList(" OCR.EXAMPLE.COM ", "ocr.example.com"));
        assertFalse(MainActivity.isApprovedCloudHostList(list, null));
        assertFalse(MainActivity.isApprovedCloudHostList(null, "api.deepseek.com"));
        assertEquals("api.deepseek.com", MainActivity.mergeApprovedCloudHosts(" API.DEEPSEEK.COM ,bad, ", "api.deepseek.com"));
        String many = "";
        for (int i = 0; i < 20; i++) many = MainActivity.mergeApprovedCloudHosts(many, "h" + i + ".example.com");
        assertEquals(16, many.split(",").length);
        assertFalse(MainActivity.isApprovedCloudHostList(many, "h0.example.com"));
        assertTrue(MainActivity.isApprovedCloudHostList(many, "h19.example.com"));
    }
}
