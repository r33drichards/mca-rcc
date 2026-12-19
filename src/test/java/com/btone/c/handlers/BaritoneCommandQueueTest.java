package com.btone.c.handlers;

import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.util.concurrent.CountDownLatch;

import static org.junit.jupiter.api.Assertions.*;

class BaritoneCommandQueueTest {
    @Test
    void cancelsOnlyQueuedWorkAndDispatchesRemainingCommandsInOrder() {
        var jobs = new BaritoneCommandQueue();
        var running = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var order = new StringBuilder();

        assertTimeoutPreemptively(Duration.ofSeconds(5), () -> {
            int first = jobs.submit(() -> {
                running.countDown();
                release.await();
                order.append("first");
                return true;
            });
            try {
                running.await();
                int cancelled = jobs.submit(() -> {
                    order.append("cancelled");
                    return true;
                });
                int last = jobs.submit(() -> {
                    order.append("last");
                    return false;
                });
                assertEquals("pending", jobs.result(last).state());
                assertFalse(jobs.cancelQueued(first));
                assertTrue(jobs.cancelQueued(cancelled));
                assertEquals("cancelled", jobs.result(cancelled).state());

                release.countDown();
                while (jobs.result(last).state().equals("pending")) Thread.sleep(5);
                assertEquals(new BaritoneCommandQueue.Result("dispatched", true, null), jobs.result(first));
                assertEquals(new BaritoneCommandQueue.Result("dispatched", false, null), jobs.result(last));
                assertEquals("firstlast", order.toString());
            } finally {
                release.countDown();
            }
        });
    }
}
