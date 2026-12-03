# How does a device camera reach the app?

Through the service, never straight from the camera (ADR 0035 phase 5). A camera is an address on the
service computer's network: an ESP32-CAM's MJPEG stream (`http://<ip>:81/stream`) or a snapshot address
(`http://<ip>/capture`). It is kept in the device home's `.vidar/device.json` (`cameras`).

## 1. Why not load the camera's address in an `<img>`?

- The desktop app's content policy allows pictures only from itself, `data:`, and the local service
  (`img-src` in `tauri.conf.json`). It does not allow an address on the LAN.
- A phone that reaches Vidar from outside (remote access) cannot see the LAN at all.

So the service passes the camera through. `CameraFeeds.serve` (`apps/service/src/camera-feeds.ts`)
answers `/camera/<token>/<deviceId>/<index>` by fetching the camera and returning its body as a stream.
The `multipart/x-mixed-replace` of an MJPEG stream flows through untouched, and an `<img>` plays it.
Both listeners serve it:

- the loopback one for the desktop app;
- the remote one for paired devices, the owner's only.

## 2. The token

The loopback listener has no sign-in. Any web page could put `http://127.0.0.1:7420/camera/...` in an
`<img>` and show the owner's camera. That is why the path starts with a token: 32 random hex characters
made at each start of the service. It reaches only the owner, inside `DeviceSummary.cameras[].view`. A
wrong token is a 404, and so is a camera number that is not set up.

## 3. Streams and snapshots in the pane

`CameraFeedView` (`DeviceCameras.tsx`) builds the address from `serviceHttp()` and the view path:

- a stream stays one request;
- a snapshot camera gets a new `?t=` every two seconds, so the browser asks again.

If the camera does not answer, the tile says so and offers "Try again".

## 4. Keeping a frame

"Keep a frame" (`device_camera_snapshot`) and the bot's `device_feed` snapshot work the same way:

1. fetch the camera for at most 10 seconds;
2. read until the first whole JPEG, from `FF D8` to `FF D9` (`firstJpeg`), which works for a snapshot
   address and for a stream alike;
3. stop reading;
4. save it as `camera/<time>-<name>.jpg` in the home.

The board's own camera (the firmware's chunked photo over MQTT, `device_camera`) saves there too. So the
Cameras tab and the camera pane show one strip of kept photos, whichever camera took them.
