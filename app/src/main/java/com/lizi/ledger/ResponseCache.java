package com.lizi.ledger;

import java.util.LinkedHashMap;

/** A bounded, insertion-ordered store for asynchronous JavaScript bridge responses. */
final class ResponseCache {
    private final int capacity;
    private final LinkedHashMap<String, String> entries = new LinkedHashMap<String, String>();

    ResponseCache(int capacity) {
        if (capacity < 1) throw new IllegalArgumentException("capacity must be positive");
        this.capacity = capacity;
    }

    synchronized void put(String key, String value) {
        if (key == null || key.isEmpty() || value == null) return;
        entries.remove(key);
        entries.put(key, value);
        while (entries.size() > capacity) {
            String oldest = entries.keySet().iterator().next();
            entries.remove(oldest);
        }
    }

    synchronized String take(String key) {
        return key == null ? null : entries.remove(key);
    }

    synchronized int size() {
        return entries.size();
    }

    synchronized void clear() {
        entries.clear();
    }
}
