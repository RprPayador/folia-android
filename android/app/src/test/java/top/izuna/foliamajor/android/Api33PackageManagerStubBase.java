package top.izuna.foliamajor.android;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import java.util.List;

/**
 * Java base stub for Android 13+ PackageManager overloads so pure JVM unit tests can record
 * API 33+ calls without Kotlin's generated non-null check failing on Android stub
 * PackageInfoFlags.of(0) / ResolveInfoFlags.of(...) returning null under returnDefaultValues.
 */
@SuppressWarnings("deprecation")
public abstract class Api33PackageManagerStubBase extends PackageManager {

    protected abstract PackageInfo onGetPackageInfoApi33(String packageName)
            throws NameNotFoundException;

    protected abstract List<ResolveInfo> onQueryIntentActivitiesApi33(Intent intent);

    @Override
    public PackageInfo getPackageInfo(String packageName, PackageInfoFlags flags)
            throws NameNotFoundException {
        return onGetPackageInfoApi33(packageName);
    }

    @Override
    public List<ResolveInfo> queryIntentActivities(Intent intent, ResolveInfoFlags flags) {
        return onQueryIntentActivitiesApi33(intent);
    }
}
