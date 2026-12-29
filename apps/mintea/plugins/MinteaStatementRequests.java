package com.mintea.app;

import java.io.IOException;
import okhttp3.Interceptor;
import okhttp3.MediaType;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okio.BufferedSink;

/** Keep an interrupted statement request under the reader's control. */
final class MinteaStatementRequests implements Interceptor {
  private static boolean isStatement(String path) {
    switch (path) {
      case "/rest/v1/rpc/import_reviewed_csv_transactions_v5":
      case "/rest/v1/rpc/import_reviewed_bank_statement":
      case "/rest/v1/rpc/import_reviewed_apple_card":
      case "/rest/v1/rpc/import_reviewed_simplefin_statement":
        return true;
      default:
        return false;
    }
  }

  @Override public Response intercept(Chain chain) throws IOException {
    Request request = chain.request();
    RequestBody body = request.body();
    if (!"POST".equals(request.method()) || body == null || body.isOneShot()
        || !isStatement(request.url().encodedPath())) {
      return chain.proceed(request);
    }

    // OkHttp can repeat a buffered POST below fetch on a pooled connection
    // failure or a 408. Mark the original body before the retry interceptor.
    // No parsing, logging, buffering or change to other calls is needed.
    RequestBody once = new RequestBody() {
      @Override public MediaType contentType() { return body.contentType(); }
      @Override public long contentLength() throws IOException { return body.contentLength(); }
      @Override public boolean isDuplex() { return body.isDuplex(); }
      @Override public boolean isOneShot() { return true; }
      @Override public void writeTo(BufferedSink sink) throws IOException { body.writeTo(sink); }
    };
    return chain.proceed(request.newBuilder().post(once).build());
  }
}
