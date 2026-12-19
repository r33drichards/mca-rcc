package com.btone.c.handlers;

import java.util.LinkedHashMap;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Callable;
import java.util.concurrent.FutureTask;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/** Serial dispatch and a bounded history shared by successive Lua evaluations. */
final class BaritoneCommandQueue {
    private static final int MAX_PENDING = 32;
    private static final int HISTORY_LIMIT = 128;

    private final ThreadPoolExecutor worker = new ThreadPoolExecutor(
            1, 1, 30, TimeUnit.SECONDS, new ArrayBlockingQueue<>(MAX_PENDING),
            Thread.ofPlatform().daemon().name("mca-rcc-baritone").factory());
    private final LinkedHashMap<Integer, FutureTask<Boolean>> jobs = new LinkedHashMap<>();
    private int nextId = 1;

    BaritoneCommandQueue() {
        worker.allowCoreThreadTimeOut(true);
    }

    synchronized int submit(Callable<Boolean> command) {
        var task = new FutureTask<>(command);
        worker.execute(task);
        int id = nextId++;
        jobs.put(id, task);
        if (jobs.size() > HISTORY_LIMIT) jobs.pollFirstEntry();
        return id;
    }

    synchronized Result result(int id) {
        var task = jobs.get(id);
        if (task == null) return null;
        return switch (task.state()) {
            case RUNNING -> new Result("pending", null, null);
            case SUCCESS -> new Result("dispatched", task.resultNow(), null);
            case FAILED -> new Result("failed", null, task.exceptionNow().toString());
            case CANCELLED -> new Result("cancelled", null, null);
        };
    }

    synchronized boolean cancelQueued(int id) {
        var task = jobs.get(id);
        return task != null && worker.remove(task) && task.cancel(false);
    }

    record Result(String state, Boolean recognized, String error) {}
}
