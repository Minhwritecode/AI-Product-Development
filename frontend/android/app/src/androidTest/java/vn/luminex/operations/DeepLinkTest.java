package vn.luminex.operations;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;

import android.content.Context;
import android.content.Intent;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class DeepLinkTest {
    @Test
    public void opensGuestRouteInLuminex() {
        Context app = InstrumentationRegistry.getInstrumentation().getTargetContext();
        Intent view = new Intent(Intent.ACTION_VIEW, Uri.parse("luminex://open/guest"));
        view.addCategory(Intent.CATEGORY_BROWSABLE);
        view.setPackage(app.getPackageName());

        ResolveInfo target = app.getPackageManager().resolveActivity(view, 0);
        assertNotNull(target);
        assertEquals("vn.luminex.operations.MainActivity", target.activityInfo.name);
    }
}
