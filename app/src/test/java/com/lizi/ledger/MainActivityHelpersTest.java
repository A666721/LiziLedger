package com.lizi.ledger;

import org.junit.Test;

import static org.junit.Assert.assertEquals;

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
}