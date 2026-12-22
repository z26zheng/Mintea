package __MINTEA_PACKAGE__;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.widget.RemoteViews;

public final class MinteaHomeWidget extends AppWidgetProvider {
  @Override
  public void onUpdate(Context context, AppWidgetManager manager, int[] widgetIds) {
    RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.mintea_home_widget);
__MINTEA_WIDGET_ACTIONS__
    for (int widgetId : widgetIds) {
      manager.updateAppWidget(widgetId, views);
    }
  }

  private static void bind(RemoteViews views, Context context, int viewId, String url) {
    // The distinct data URIs identify the pending intents. Mintea's singleTask
    // activity passes each incoming URL to the same gated shortcut handler.
    Intent launch = new Intent(Intent.ACTION_VIEW, Uri.parse(url))
      .setClassName(context, "__MINTEA_ACTIVITY__")
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    views.setOnClickPendingIntent(viewId,
      PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE));
  }
}
