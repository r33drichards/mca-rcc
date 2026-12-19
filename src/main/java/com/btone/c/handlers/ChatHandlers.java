package com.btone.c.handlers;

import com.btone.c.ClientThread;
import com.btone.c.rpc.RpcRouter;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import net.minecraft.client.Minecraft;

import net.minecraft.network.chat.ClickEvent;
import net.minecraft.network.chat.Component;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.Iterator;
import java.util.List;

public final class ChatHandlers {
    private static final ObjectMapper M = new ObjectMapper();
    private static final int BUFFER_MAX = 256;
    private static final Deque<String> RECENT = new ArrayDeque<>();
    private static final int BUTTON_MAX = 32;
    private static final Deque<Button> BUTTONS = new ArrayDeque<>();

    /**
     * A clickable piece of a chat message.
     *
     * Servers put real choices here — a minigame's "Play Again" is a click
     * event, not a command anybody can type — so the text alone is not enough
     * to act on what the server offered.
     */
    public record Button(String label, String kind, String command) {}

    private ChatHandlers() {}

    /** Called by GameEvents when a chat message is received. */
    public static synchronized void record(String line) {
        RECENT.addLast(line);
        while (RECENT.size() > BUFFER_MAX) RECENT.removeFirst();
    }

    /** Remember whatever of `message` can be clicked. */
    public static synchronized void recordButtons(Component message) {
        for (Button b : collect(message)) {
            BUTTONS.addLast(b);
            while (BUTTONS.size() > BUTTON_MAX) BUTTONS.removeFirst();
        }
    }

    /**
     * Every clickable run in a message, outermost first.
     *
     * A server may split one button across several runs — CubeCraft's end
     * screen styles "Play Again" as the words "Play" and "Again", each
     * carrying /playagain now — so neighbouring runs that share a command are
     * joined back into the single button a player sees.
     */
    static List<Button> collect(Component message) {
        List<Button> found = new ArrayList<>();
        walk(message, found);
        return merge(found);
    }

    private static List<Button> merge(List<Button> parts) {
        List<Button> merged = new ArrayList<>();
        for (Button part : parts) {
            Button last = merged.isEmpty() ? null : merged.get(merged.size() - 1);
            boolean joins = last != null
                && last.command() != null
                && last.command().equals(part.command())
                && last.kind().equals(part.kind());
            if (joins) {
                merged.set(merged.size() - 1,
                    new Button(last.label() + " " + part.label(), part.kind(), part.command()));
            } else {
                merged.add(part);
            }
        }
        return merged;
    }

    private static void walk(Component node, List<Button> found) {
        if (node == null) return;
        ClickEvent click = node.getStyle() == null ? null : node.getStyle().getClickEvent();
        if (click != null) {
            String label = node.getString();
            if (label != null && !label.isBlank()) {
                found.add(new Button(label.trim(), click.action().name(), commandOf(click)));
            }
        }
        for (Component child : node.getSiblings()) walk(child, found);
    }

    /** The command behind a click, when there is one to send. */
    private static String commandOf(ClickEvent click) {
        if (click instanceof ClickEvent.RunCommand run) return run.command();
        if (click instanceof ClickEvent.SuggestCommand suggest) return suggest.command();
        return null;
    }

    /** The most recently offered button whose label contains `want`. */
    public static synchronized Button findButton(String want) {
        String needle = want.toLowerCase();
        Button match = null;
        for (Button b : BUTTONS) {
            if (b.label().toLowerCase().contains(needle)) match = b;
        }
        return match;
    }

    public static void registerAll(RpcRouter r) {
        r.register("chat.send", params -> {
            // Fire-and-forget. sendChatMessage in offline mode triggers chat-signing
            // which can block for seconds; submit().get() would time us out.
            String text = params.get("text").asText();
            Minecraft.getInstance().execute(() -> {
                var nh = Minecraft.getInstance().getConnection();
                if (nh == null) return;
                if (text.startsWith("/")) nh.sendCommand(text.substring(1));
                else nh.sendChat(text);
            });
            ObjectNode n = M.createObjectNode();
            n.put("queued", true);
            return n;
        });
        r.register("chat.recent", params -> {
            int requested = params == null || params.isNull() ? 50 : params.path("n").asInt(50);
            int n = Math.max(0, Math.min(requested, BUFFER_MAX));
            ObjectNode root = M.createObjectNode();
            var arr = root.putArray("messages");
            synchronized (ChatHandlers.class) {
                int total = RECENT.size();
                int skip = Math.max(0, total - n);
                Iterator<String> it = RECENT.iterator();
                int i = 0;
                while (it.hasNext()) {
                    String s = it.next();
                    if (i++ < skip) continue;
                    arr.add(s);
                }
            }
            return root;
        });
        r.register("chat.buttons", params -> {
            ObjectNode root = M.createObjectNode();
            var arr = root.putArray("buttons");
            synchronized (ChatHandlers.class) {
                for (Button b : BUTTONS) {
                    ObjectNode n = arr.addObject();
                    n.put("label", b.label());
                    n.put("kind", b.kind());
                    if (b.command() == null) n.putNull("command");
                    else n.put("command", b.command());
                }
            }
            return root;
        });
        r.register("chat.click", params -> {
            String want = params.get("label").asText();
            Button button = findButton(want);
            ObjectNode n = M.createObjectNode();
            if (button == null) {
                n.put("clicked", false);
                n.put("why", "no button offered whose label contains " + want);
                return n;
            }
            n.put("label", button.label());
            n.put("kind", button.kind());
            if (button.command() == null) {
                // OPEN_URL, SHOW_DIALOG and friends have nothing to send.
                n.put("clicked", false);
                n.put("why", "a " + button.kind() + " button cannot be sent as a command");
                return n;
            }
            String command = button.command();
            Minecraft.getInstance().execute(() -> {
                var nh = Minecraft.getInstance().getConnection();
                if (nh == null) return;
                if (command.startsWith("/")) nh.sendCommand(command.substring(1));
                else nh.sendCommand(command);
            });
            n.put("clicked", true);
            n.put("command", command);
            return n;
        });
    }
}
