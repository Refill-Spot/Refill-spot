import { createHash } from "node:crypto";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/server";

export const EXCHANGE_ALREADY_CLAIMED = "exchange_already_claimed";

// Supabase Auth does not lock a PKCE code while exchanging it, so overlapping
// requests on different servers could each receive a session. The database
// lets one of them through. The verifier is part of the fingerprint so that
// someone holding only the code cannot block its owner.
async function claimExchange(body: unknown) {
  const { auth_code, code_verifier } = JSON.parse(String(body));
  const fingerprint = createHash("sha256")
    .update(`${auth_code}\n${code_verifier}`)
    .digest("hex");
  const { data, error } = await createServiceRoleSupabaseClient()!
    .rpc("claim_auth_callback", { p_fingerprint: fingerprint })
    .abortSignal(AbortSignal.timeout(5000));
  if (error) {
    throw new Error("Claim unavailable");
  }
  return data;
}

// The SDK calls this only after finding a verifier, so a browser without one
// never uses up the claim. If the claim cannot be confirmed, do not exchange.
export const exchangeOnceFetch: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (
    url.pathname !== "/auth/v1/token" ||
    url.searchParams.get("grant_type") !== "pkce"
  ) {
    return fetch(input, init);
  }
  try {
    if (!(await claimExchange(init?.body))) {
      return Response.json(
        { error_code: EXCHANGE_ALREADY_CLAIMED, msg: "Already claimed" },
        { status: 409 },
      );
    }
  } catch {
    return Response.json({ msg: "Claim unavailable" }, { status: 503 });
  }
  return fetch(input, init);
};
