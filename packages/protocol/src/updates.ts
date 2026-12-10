/**
 * Updates from GitHub Releases (ADR 0044). The desktop app finds and downloads a release itself; before it
 * installs, it asks the service to move to the same release, so the app and the service never speak two
 * protocol versions. Owner only, and never sent by an agent.
 */
import { z } from "zod";
import { request } from "./request.ts";

/** A release's version without the tag's `v`, e.g. `0.2.0`. */
export const ReleaseVersion = z.string().regex(/^\d+\.\d+\.\d+$/, "A version like 0.2.0.");

/**
 * Move the service to release `version` and restart it on that code. Acknowledged once the release is in
 * place; the service restarts right after the acknowledgement. Refused, with the reason, when the service
 * cannot update itself (see `apps/service/src/self-update.ts`).
 */
export const ServiceUpdate = request("service_update", { version: ReleaseVersion });
