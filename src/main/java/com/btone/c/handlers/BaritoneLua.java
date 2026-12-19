package com.btone.c.handlers;

import baritone.api.BaritoneAPI;
import baritone.api.IBaritone;
import baritone.api.selection.ISelection;
import baritone.api.utils.BetterBlockPos;
import baritone.api.utils.SettingsUtil;
import com.btone.c.ClientThread;
import net.minecraft.client.Minecraft;
import net.minecraft.core.Vec3i;
import org.luaj.vm2.LuaError;
import org.luaj.vm2.LuaTable;
import org.luaj.vm2.LuaValue;
import org.luaj.vm2.Varargs;
import org.luaj.vm2.lib.VarArgFunction;
import org.luaj.vm2.lib.jse.CoerceJavaToLua;

import java.util.Locale;
import java.util.concurrent.RejectedExecutionException;
import java.util.function.Function;

/** Loaded by EvalHandlers only when the optional Baritone API mod is present. */
final class BaritoneLua {
    private static final BaritoneCommandQueue COMMANDS = new BaritoneCommandQueue();

    private BaritoneLua() {}

    static LuaTable module(Minecraft mc, String version) {
        LuaTable sdk = new LuaTable();
        sdk.set("api", CoerceJavaToLua.coerce(BaritoneAPI.class));
        sdk.set("available", LuaValue.TRUE);
        sdk.set("version", version);
        bind(sdk, "class", args -> apiClass(args.checkjstring(1)));
        bind(sdk, "primary", args -> CoerceJavaToLua.coerce(primary()));
        bind(sdk, "provider", args -> CoerceJavaToLua.coerce(BaritoneAPI.getProvider()));
        bind(sdk, "settings", args -> CoerceJavaToLua.coerce(BaritoneAPI.getSettings()));
        bind(sdk, "setting", BaritoneLua::setting);
        bind(sdk, "status", args -> status(mc));
        bind(sdk, "selections", args -> selections());
        bind(sdk, "select", BaritoneLua::select);
        bind(sdk, "command", args -> queue(mc, args.checkjstring(1)));
        bind(sdk, "command_status", args -> commandStatus(args.checkint(1)));
        bind(sdk, "cancel_command", args -> LuaValue.valueOf(COMMANDS.cancelQueued(args.checkint(1))));
        return sdk;
    }

    private static void bind(LuaTable sdk, String name, Function<Varargs, LuaValue> call) {
        sdk.set(name, new VarArgFunction() {
            @Override
            public Varargs invoke(Varargs args) {
                try {
                    return call.apply(args);
                } catch (LuaError e) {
                    throw e;
                } catch (RuntimeException | LinkageError e) {
                    throw new LuaError(e.getMessage() == null ? e.toString() : e.getMessage());
                }
            }
        });
    }

    private static IBaritone primary() {
        IBaritone baritone = BaritoneAPI.getProvider().getPrimaryBaritone();
        if (baritone == null) throw new IllegalStateException("Baritone is not ready");
        return baritone;
    }

    private static LuaValue apiClass(String name) {
        if (!name.startsWith("baritone.api.") && !name.startsWith("net.minecraft.")) {
            name = "baritone.api." + name;
        }
        try {
            return CoerceJavaToLua.coerce(BaritoneAPI.class.getClassLoader().loadClass(name));
        } catch (ClassNotFoundException e) {
            throw new IllegalArgumentException("Unknown Baritone or Minecraft class: " + name, e);
        }
    }

    private static LuaValue setting(Varargs args) {
        var settings = BaritoneAPI.getSettings();
        String key = args.checkjstring(1).toLowerCase(Locale.ROOT);
        var setting = settings.byLowerName.get(key);
        if (setting == null) throw new IllegalArgumentException("Unknown Baritone setting: " + key);
        if (args.narg() > 1) {
            LuaValue value = args.arg(2);
            if (!value.isboolean() && !value.isnumber() && !value.isstring()) {
                throw new IllegalArgumentException("Supply a boolean, number, or Baritone setting string");
            }
            SettingsUtil.parseAndApply(settings, key, value.tojstring());
        }
        return CoerceJavaToLua.coerce(setting.value);
    }

    private static LuaValue status(Minecraft mc) {
        IBaritone baritone = primary();
        var pathing = baritone.getPathingBehavior();
        var control = baritone.getPathingControlManager();
        LuaTable status = new LuaTable();
        status.set("in_world", LuaValue.valueOf(mc.level != null && mc.player != null));
        status.set("pathing", LuaValue.valueOf(pathing.isPathing()));
        status.set("calculating", LuaValue.valueOf(pathing.getInProgress().isPresent()));
        status.set("selection_count", baritone.getSelectionManager().getSelections().length);
        var goal = pathing.getGoal();
        if (goal != null) status.set("goal", goal.toString());
        control.mostRecentInControl().ifPresent(process -> status.set("process", process.displayName()));
        return status;
    }

    private static LuaTable selections() {
        LuaTable list = new LuaTable();
        int index = 1;
        for (ISelection selection : primary().getSelectionManager().getSelections()) {
            list.set(index++, selectionData(selection));
        }
        return list;
    }

    private static LuaTable select(Varargs args) {
        var first = new BetterBlockPos(args.checkint(1), args.checkint(2), args.checkint(3));
        var second = new BetterBlockPos(args.checkint(4), args.checkint(5), args.checkint(6));
        return selectionData(primary().getSelectionManager().addSelection(first, second));
    }

    private static LuaTable selectionData(ISelection selection) {
        LuaTable result = new LuaTable();
        result.set("pos1", position(selection.pos1()));
        result.set("pos2", position(selection.pos2()));
        result.set("min", position(selection.min()));
        result.set("max", position(selection.max()));
        result.set("size", position(selection.size()));
        return result;
    }

    private static LuaTable position(Vec3i pos) {
        LuaTable result = new LuaTable();
        result.set("x", pos.getX());
        result.set("y", pos.getY());
        result.set("z", pos.getZ());
        return result;
    }

    private static LuaValue queue(Minecraft mc, String text) {
        String command = text.strip();
        if (command.startsWith("#")) command = command.substring(1).stripLeading();
        if (command.isEmpty()) throw new IllegalArgumentException("Baritone command is empty");

        var manager = primary().getCommandManager();
        var level = mc.level;
        var player = mc.player;
        String submitted = command;
        try {
            int id = COMMANDS.submit(() -> {
                if (!ClientThread.call(1_000, () -> mc.level == level && mc.player == player)) {
                    throw new IllegalStateException("Minecraft world or player changed before command dispatch");
                }
                return manager.execute(submitted);
            });
            return LuaValue.valueOf(id);
        } catch (RejectedExecutionException e) {
            throw new IllegalStateException("Baritone command queue is full", e);
        }
    }

    private static LuaValue commandStatus(int id) {
        var job = COMMANDS.result(id);
        if (job == null) return LuaValue.NIL;
        LuaTable result = new LuaTable();
        result.set("state", job.state());
        if (job.recognized() != null) result.set("recognized", LuaValue.valueOf(job.recognized()));
        if (job.error() != null) result.set("error", job.error());
        return result;
    }
}
