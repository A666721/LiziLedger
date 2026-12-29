package com.lizi.ledger;

import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

public class ResponseCacheTest {
    @Test public void evictsOldestEntryWithoutClearingNewerResponses() {
        ResponseCache cache = new ResponseCache(2);
        cache.put("one", "1");
        cache.put("two", "2");
        cache.put("three", "3");

        assertEquals(2, cache.size());
        assertNull(cache.take("one"));
        assertEquals("2", cache.take("two"));
        assertEquals("3", cache.take("three"));
        assertEquals(0, cache.size());
    }

    @Test public void replacingKeyDoesNotConsumeCapacityOrChangeOtherEntries() {
        ResponseCache cache = new ResponseCache(2);
        cache.put("one", "old");
        cache.put("two", "2");
        cache.put("one", "new");

        assertEquals(2, cache.size());
        assertEquals("2", cache.take("two"));
        assertEquals("new", cache.take("one"));
    }

    @Test public void ignoresInvalidEntriesAndRejectsInvalidCapacity() {
        try {
            new ResponseCache(0);
        } catch (IllegalArgumentException expected) {
            ResponseCache cache = new ResponseCache(1);
            cache.put(null, "null");
            cache.put("", "empty");
            cache.put("valid", null);
            assertEquals(0, cache.size());
            return;
        }
        throw new AssertionError("zero capacity must be rejected");
    }
}
