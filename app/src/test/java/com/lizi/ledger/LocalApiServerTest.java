package com.lizi.ledger;

import org.junit.Test;

import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class LocalApiServerTest {
    private static final String TOKEN = "0123456789abcdef0123456789abcdef";

    @Test public void acceptsTokenFromHeadersOnly() {
        Map<String, String> bearer = new HashMap<>();
        bearer.put("authorization", "Bearer " + TOKEN);
        assertTrue(LocalApiServer.isAuthorized(bearer, TOKEN));

        Map<String, String> lowerBearer = new HashMap<>();
        lowerBearer.put("authorization", "bearer " + TOKEN);
        assertTrue(LocalApiServer.isAuthorized(lowerBearer, TOKEN));

        Map<String, String> header = new HashMap<>();
        header.put("x-lizi-token", TOKEN);
        assertTrue(LocalApiServer.isAuthorized(header, TOKEN));

        Map<String, String> wrong = new HashMap<>();
        wrong.put("authorization", "Bearer wrong-token");
        assertFalse(LocalApiServer.isAuthorized(wrong, TOKEN));

        Map<String, String> basic = new HashMap<>();
        basic.put("authorization", "Basic " + TOKEN);
        assertFalse(LocalApiServer.isAuthorized(basic, TOKEN));

        Map<String, String> tokenInQuery = new HashMap<>();
        tokenInQuery.put("token", TOKEN);
        assertFalse(LocalApiServer.isAuthorized(tokenInQuery, TOKEN));

        assertFalse(LocalApiServer.isAuthorized(new HashMap<>(), TOKEN));
        assertFalse(LocalApiServer.isAuthorized(null, TOKEN));
        assertFalse(LocalApiServer.isAuthorized(bearer, ""));
    }

    @Test public void workerPoolIsBoundedAndRejectsOverflow() throws Exception {
        ExecutorService service = LocalApiServer.newWorkerPool();
        try {
            assertTrue(service instanceof ThreadPoolExecutor);
            ThreadPoolExecutor pool = (ThreadPoolExecutor) service;
            assertEquals(LocalApiServer.API_WORKER_THREADS, pool.getCorePoolSize());
            assertEquals(LocalApiServer.API_WORKER_THREADS, pool.getMaximumPoolSize());
            assertEquals(LocalApiServer.API_QUEUE_CAPACITY, pool.getQueue().remainingCapacity());

            final CountDownLatch release = new CountDownLatch(1);
            final CountDownLatch started = new CountDownLatch(LocalApiServer.API_WORKER_THREADS);
            Runnable blocker = new Runnable() {
                @Override public void run() {
                    started.countDown();
                    try { release.await(5, TimeUnit.SECONDS); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
                }
            };
            int capacity = LocalApiServer.API_WORKER_THREADS + LocalApiServer.API_QUEUE_CAPACITY;
            for (int i = 0; i < capacity; i++) pool.execute(blocker);
            assertTrue(started.await(2, TimeUnit.SECONDS));

            boolean rejected = false;
            try {
                pool.execute(blocker);
            } catch (RejectedExecutionException expected) {
                rejected = true;
            }
            assertTrue("bounded API pool should reject excess work", rejected);
            release.countDown();
        } finally {
            service.shutdownNow();
        }
    }
}