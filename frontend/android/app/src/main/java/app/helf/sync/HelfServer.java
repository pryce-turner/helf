package app.helf.sync;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Helf's watch mirror, {@code /api/watch/files}: the same two calls as
 * {@code watchApi} in {@code frontend/src/lib/api.ts}. The server re-checks
 * size, mtime and CRC from the headers, so nothing is trusted from here.
 *
 * Also the scale's two calls (plan 0029): a reachability check, and
 * {@code POST /api/body-composition/sync/scale}, the route the web drain posts
 * to ({@code bodyCompositionApi.syncScale}), which fixes the source and
 * deduplicates on {@code UNIQUE (observed_at, source)}.
 */
public class HelfServer implements WatchSync.Api, ScaleSync.Api {
    private static final int CONNECT_TIMEOUT_MS = 15_000;
    private static final int READ_TIMEOUT_MS = 60_000;

    private final String baseUrl;

    public HelfServer(String baseUrl) {
        this.baseUrl = baseUrl.endsWith("/") ? baseUrl.substring(0, baseUrl.length() - 1) : baseUrl;
    }

    @Override
    public Map<String, WatchSync.Held> manifest() throws IOException {
        HttpURLConnection c = open("/api/watch/files");
        try {
            String body = new String(readAll(c, "GET /api/watch/files"), StandardCharsets.UTF_8);
            JSONArray files = new JSONObject(body).getJSONArray("files");
            Map<String, WatchSync.Held> held = new HashMap<>();
            for (int i = 0; i < files.length(); i++) {
                JSONObject f = files.getJSONObject(i);
                held.put(f.getString("path"), new WatchSync.Held(f.getLong("size"), f.getString("mtime")));
            }
            return held;
        } catch (JSONException e) {
            throw new IOException("Helf's manifest was not the expected JSON: " + e.getMessage(), e);
        } finally {
            c.disconnect();
        }
    }

    @Override
    public void upload(Discovery.WatchFile file, byte[] bytes, long crc) throws IOException {
        String query = "?path=" + URLEncoder.encode(file.path, "UTF-8");
        HttpURLConnection c = open("/api/watch/files" + query);
        try {
            c.setRequestMethod("PUT");
            c.setDoOutput(true);
            c.setFixedLengthStreamingMode(bytes.length);
            c.setRequestProperty("Content-Type", "application/octet-stream");
            c.setRequestProperty("X-Watch-Size", Long.toString(file.size));
            c.setRequestProperty("X-Watch-Mtime", file.mtime);
            c.setRequestProperty("X-Watch-Crc32", String.format(Locale.ROOT, "%08x", crc));
            try (OutputStream out = c.getOutputStream()) {
                out.write(bytes);
            }
            readAll(c, "PUT " + file.path);
        } finally {
            c.disconnect();
        }
    }

    @Override
    public void reachable() throws IOException {
        HttpURLConnection c = open("/api/body-composition/stats");
        try {
            readAll(c, "GET /api/body-composition/stats");
        } finally {
            c.disconnect();
        }
    }

    @Override
    public ScaleSync.Uploaded upload(java.util.List<String> readingsJson) throws IOException {
        byte[] body = ("{\"readings\":[" + String.join(",", readingsJson) + "]}").getBytes(StandardCharsets.UTF_8);
        HttpURLConnection c = open("/api/body-composition/sync/scale");
        try {
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setFixedLengthStreamingMode(body.length);
            c.setRequestProperty("Content-Type", "application/json");
            try (OutputStream out = c.getOutputStream()) {
                out.write(body);
            }
            String response = new String(readAll(c, "POST /api/body-composition/sync/scale"), StandardCharsets.UTF_8);
            try {
                JSONObject r = new JSONObject(response);
                return new ScaleSync.Uploaded(r.getInt("readings_received"), r.getInt("imported"), r.getInt("skipped"));
            } catch (JSONException e) {
                throw new IOException("Helf's scale response was not the expected JSON: " + e.getMessage(), e);
            }
        } finally {
            c.disconnect();
        }
    }

    private HttpURLConnection open(String path) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(baseUrl + path).openConnection();
        c.setConnectTimeout(CONNECT_TIMEOUT_MS);
        c.setReadTimeout(READ_TIMEOUT_MS);
        c.setUseCaches(false);
        return c;
    }

    private static byte[] readAll(HttpURLConnection c, String what) throws IOException {
        int code = c.getResponseCode();
        InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        if (in != null) {
            try (InputStream s = in) {
                byte[] chunk = new byte[8192];
                int n;
                while ((n = s.read(chunk)) > 0) buf.write(chunk, 0, n);
            }
        }
        if (code >= 400) {
            String detail = buf.toString("UTF-8");
            if (detail.length() > 200) detail = detail.substring(0, 200);
            throw new IOException(what + ": HTTP " + code + (detail.isEmpty() ? "" : " " + detail));
        }
        return buf.toByteArray();
    }
}
