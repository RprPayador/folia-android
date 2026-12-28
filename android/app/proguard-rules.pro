# Project-specific R8/ProGuard rules for Folia Android.
# Keep rules are intentionally minimal to preserve R8 shrinking and verification effectiveness.

# Preserve stack trace debugging metadata for crash symbolication with mapping.txt.
-keepattributes SourceFile,LineNumberTable

# Explicitly keep the FoliaAndroidPlugin Capacitor bridge facade and its reflective entry points.
-keep class top.izuna.foliamajor.android.FoliaAndroidPlugin {
    public <init>();
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
}

# Keep all Capacitor plugins and reflective plugin/callback entry points.
-keep @com.getcapacitor.annotation.CapacitorPlugin class * {
    public <init>();
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
}

# Keep WebView JavaScript bridge methods invoked by name from JavaScript.
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
