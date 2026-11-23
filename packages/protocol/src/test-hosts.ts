/**
 * Where an agent could run app tests on the service computer: an Android device or emulator, an iOS
 * simulator, an isolated Windows desktop. Detection only reports what is present and why something is
 * missing; it never stands in for a test run.
 */
import { z } from "zod";

export const TestHostState = z.enum(["ready", "missing"]);

export const TestHost = z.object({
  kind: z.enum(["android-device", "android-emulator", "ios-simulator", "desktop-isolated"]),
  state: TestHostState,
  /** What was found (a device serial, a tool path) or exactly what is missing and how to add it. */
  detail: z.string().max(500),
});
export type TestHost = z.infer<typeof TestHost>;
