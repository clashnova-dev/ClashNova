# libbox is called over JNI, and calls back into the classes that implement its interfaces.
-keep class go.** { *; }
-keep class io.nekohasekai.libbox.** { *; }
-keep class * implements io.nekohasekai.libbox.** { *; }
-keep class com.qusadprod.sing_box.** { *; }
-dontwarn go.**
-dontwarn io.nekohasekai.libbox.**

# libnova_lan.so finds these by name.
-keep class dev.airport.nsh.LanNative { *; }

# ML Kit (scanning) creates its registrars by reflection; R8's full mode would drop their constructors.
-keep class * implements com.google.firebase.components.ComponentRegistrar { <init>(); }
