package com.btone.c.handlers;

import org.luaj.vm2.lib.jse.LuajavaLib;

/** Minecraft and Fabric mods live in Knot, outside the system class loader. */
public final class FabricLuajavaLib extends LuajavaLib {
    @Override
    protected Class<?> classForName(String name) throws ClassNotFoundException {
        return Class.forName(name, true, FabricLuajavaLib.class.getClassLoader());
    }
}
