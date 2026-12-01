import { unsentCount, wipeFieldData } from "@/lib/jobs/field-store";

/**
 * Sign out on this device. Field jobs kept on the device (customers' names, phones and addresses,
 * unsent photos) are wiped too; when some work is still unsent, the person is asked first.
 * Returns false when they chose to stay signed in.
 */
export async function signOutHere() {
  const unsent = await unsentCount().catch(() => 0);
  if (unsent && !window.confirm(`${unsent} job change${unsent === 1 ? " is" : "s are"} saved on this device and not sent yet (no signal). Signing out deletes ${unsent === 1 ? "it" : "them"}. Sign out anyway?`)) return false;
  await wipeFieldData().catch(() => {});
  await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
  window.location.reload();
  return true;
}
