# WebView JS 桥接依赖固定类名与方法名：保留 Bridge、MainActivity 及其所有回调内部类。
-keepattributes JavascriptInterface,Annotation,Signature,InnerClasses,EnclosingMethod

-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

-keep class com.lizi.ledger.MainActivity { *; }
-keep class com.lizi.ledger.MainActivity$* { *; }
-keep class com.lizi.ledger.MainActivity$Bridge { *; }