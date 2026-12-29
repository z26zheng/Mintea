package com.mintea.app;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import okhttp3.Call;
import okhttp3.EventListener;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/** Loopback only. No Android device, Supabase project, or statement file. */
public final class TestStatementRequests {
  private static final byte[] EXAMPLE = "{\"rows\":[1,2]}".getBytes(StandardCharsets.UTF_8);

  private static void exercise(String rpc, boolean pooled, int firstStatus, boolean protectedBody)
      throws Exception {
    HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    String path = "/rest/v1/rpc/" + rpc;
    AtomicInteger received = new AtomicInteger();
    AtomicInteger writes = new AtomicInteger();
    server.createContext(path, exchange -> {
      try (exchange) {
        if ("GET".equals(exchange.getRequestMethod())) {
          exchange.sendResponseHeaders(204, -1);
          return;
        }
        if (!"POST".equals(exchange.getRequestMethod()) ||
            !Arrays.equals(EXAMPLE, exchange.getRequestBody().readAllBytes())) {
          exchange.sendResponseHeaders(400, -1);
          return;
        }
        int status = received.incrementAndGet() == 1 ? firstStatus : 204;
        // A zero in the fixture drops the connection after receiving the body.
        if (status != 0) exchange.sendResponseHeaders(status, -1);
      }
    });
    server.start();
    OkHttpClient client = new OkHttpClient.Builder()
        .proxy(Proxy.NO_PROXY)
        .addInterceptor(new MinteaStatementRequests())
        .callTimeout(5, TimeUnit.SECONDS)
        .eventListener(new EventListener() {
          @Override public void requestBodyEnd(Call call, long bytes) {
            if (bytes == EXAMPLE.length) writes.incrementAndGet();
          }
        }).build();
    try {
      String url = "http://127.0.0.1:" + server.getAddress().getPort() + path + "?select=*";
      if (pooled) {
        try (Response warmup = client.newCall(new Request.Builder().url(url).build()).execute()) {
          if (warmup.code() != 204) throw new AssertionError("Warmup failed");
        }
      }
      Request request = new Request.Builder().url(url)
          .post(RequestBody.create(EXAMPLE, MediaType.get("application/json"))).build();
      int code = 0;
      try (Response reply = client.newCall(request).execute()) {
        code = reply.code();
      } catch (IOException lost) {
        if (firstStatus != 0) throw lost;
      }
      // Controls prove a replay actually occurs with this library and server.
      boolean repeated = !protectedBody && (firstStatus == 408 || firstStatus == 0 && pooled);
      if (writes.get() != (repeated ? 2 : 1) || received.get() != writes.get() ||
          code != (repeated ? 204 : firstStatus)) {
        throw new AssertionError(rpc + " pooled=" + pooled + " first=" + firstStatus
            + " wrote=" + writes + " received=" + received + " result=" + code);
      }
    } finally {
      client.connectionPool().evictAll();
      server.stop(0);
    }
  }

  public static void main(String[] args) throws Exception {
    for (boolean pooled : new boolean[]{false, true}) {
      for (int status : new int[]{0, 408, 503}) {
        for (String rpc : new String[]{"import_reviewed_csv_transactions_v5",
            "import_reviewed_bank_statement", "import_reviewed_apple_card",
            "import_reviewed_simplefin_statement"}) {
          exercise(rpc, pooled, status, true);
        }
        exercise("check_simplefin_import_receipt", pooled, status, false);
        exercise("import_reviewed_bank_statement_other", pooled, status, false);
      }
    }
    System.out.println("Passed 24 statement checks and 12 control requests.");
  }
}
