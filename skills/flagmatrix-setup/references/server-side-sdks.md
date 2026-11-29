<!-- Bundled with the flagmatrix-setup skill so the agent never fetches code from a URL at run time. Source: flagmatrix/docs/server-side-sdks.md -->

# Server-side SDKs

If your backend evaluates flags (server-rendered pages, API responses that depend on a flag), it must evaluate them through the shim for preview requests. Browser-only apps do not need this; see the FlagMatrix docs on browser-only apps.

## Why

Each version FlagMatrix opens carries a slot cookie, `fm_slot=slot_3`. Your server reads it and asks Flagsmith for the flags of identity `fm:slot_3:<userId>`. The shim recognises that identity, replaces the traits with the version's persona traits, evaluates segments for real on a **transient** identity (nothing is stored), forces the flag variants for that version, and strips `metadata.experiment` so nothing counts as an experiment exposure.

## The three rules

1. **Point the SDK's API URL at the shim:** `http://flagmatrix:4001/api/v1/` (same compose network) or `http://<host>:4001/api/v1/`.
2. **When the request carries cookie `fm_slot`, use identity `fm:<slot>:<userId>`.** Otherwise use the normal user id. You do not need the persona traits: the shim overwrites them with the version's traits.
3. **Remote evaluation only, no caching for preview requests.** Do not use local evaluation, and do not serve preview requests from a flag cache (in Next.js, `cache: "no-store"`).

The shim passes requests without a slot straight through to Flagsmith, so normal users are unaffected.

## Is my integration wired?

Send one request with a slot nobody registered. The shim must refuse it:

```sh
curl -si -X POST http://localhost:4001/api/v1/identities/ \
  -H "X-Environment-Key: $FLAGSMITH_ENVIRONMENT_KEY" -H 'Content-Type: application/json' \
  -d '{"identifier":"fm:slot_999:u1","traits":[]}'
# HTTP/1.1 409 Conflict
# {"error":"unknown_slot","message":"Register a plan containing this slot before making preview requests."}
```

Then do the same through your SDK, with the identity `fm:slot_999:u1` (or a request carrying the cookie `fm_slot=slot_999`):

- **409 or an SDK error:** the SDK talks to the shim and the identity is built correctly. A plain identity such as `u1` returns flags as usual.
- **Flags come back for `fm:slot_999:u1`:** the SDK is not going through the shim (check the API URL, and that nothing sits in between).
- **Defaults come back, no error:** you configured a default flag handler. Most SDKs then swallow the 409 and return defaults. Test with the handler disabled, or look at `GET /__flagmatrix/stats` on the shim.

Only `fm:slot_<number>:<user>` identities are treated as preview identities. Any other identifier starting with `fm:` is refused with 409 too.

Snippets below were run against the shim of the working example in the Crave demo of the FlagMatrix repository with the plain identity (flags returned) and with `fm:slot_999:u1` (refused with 409).

## Node (`flagsmith-nodejs`)

Verified against `flagsmith-nodejs@8.1.2`. The package exports `Flagsmith` by name (there is no default export).

```js
import { Flagsmith } from "flagsmith-nodejs";

const flagsmith = new Flagsmith({
  environmentKey: process.env.FLAGSMITH_ENVIRONMENT_KEY,
  apiUrl: process.env.FLAGSMITH_API_URL ?? "http://flagmatrix:4001/api/v1/",
  // enableLocalEvaluation must stay off (the default)
});

export function identityFor(cookieHeader, userId) {
  const slot = /(?:^|;\s*)fm_slot=(slot_\d+)/.exec(cookieHeader ?? "")?.[1];
  return slot ? `fm:${slot}:${userId}` : userId;
}

// Express example
app.get("/checkout", async (req, res) => {
  const flags = await flagsmith.getIdentityFlags(identityFor(req.headers.cookie, req.user.id), {
    plan: req.user.plan,
  });
  res.render("checkout", { variant: flags.getFeatureValue("checkout_flow") });
});
```

Wiring test: `getIdentityFlags("fm:slot_999:u1")` rejects with `getIdentityFlags failed and no default flag handler was provided`.

## Python (`flagsmith`)

Verified against `flagsmith==6.7.0`.

```python
import os, re
from flagsmith import Flagsmith

flagsmith = Flagsmith(
    environment_key=os.environ["FLAGSMITH_ENVIRONMENT_KEY"],
    api_url=os.environ.get("FLAGSMITH_API_URL", "http://flagmatrix:4001/api/v1/"),
    # enable_local_evaluation must stay False (the default)
)

_SLOT = re.compile(r"(?:^|;\s*)fm_slot=(slot_\d+)")

def identity_for(cookie_header: str | None, user_id: str) -> str:
    m = _SLOT.search(cookie_header or "")
    return f"fm:{m.group(1)}:{user_id}" if m else user_id

# Flask example
@app.get("/checkout")
def checkout():
    flags = flagsmith.get_identity_flags(
        identity_for(request.headers.get("Cookie"), current_user.id),
        traits={"plan": current_user.plan},
    )
    return render_template("checkout.html", variant=flags.get_feature_value("checkout_flow"))
```

Wiring test: `get_identity_flags("fm:slot_999:u1")` raises `FlagsmithAPIError: Unable to get valid response from Flagsmith API.`

## Go (`github.com/Flagsmith/flagsmith-go-client/v4`)

Verified against `github.com/Flagsmith/flagsmith-go-client/v4 v4.4.0` (`go get github.com/Flagsmith/flagsmith-go-client/v4`).

```go
package flags

import (
	"context"
	"net/http"
	"os"
	"regexp"

	flagsmith "github.com/Flagsmith/flagsmith-go-client/v4"
)

var client = flagsmith.NewClient(
	os.Getenv("FLAGSMITH_ENVIRONMENT_KEY"),
	flagsmith.WithBaseURL("http://flagmatrix:4001/api/v1/"),
	// do not use WithLocalEvaluation
)

var slotRe = regexp.MustCompile(`^slot_\d+$`)

func IdentityFor(r *http.Request, userID string) string {
	if c, err := r.Cookie("fm_slot"); err == nil && slotRe.MatchString(c.Value) {
		return "fm:" + c.Value + ":" + userID
	}
	return userID
}

func CheckoutVariant(r *http.Request, userID string) (string, error) {
	traits := []*flagsmith.Trait{{TraitKey: "plan", TraitValue: "free"}}
	flags, err := client.GetIdentityFlags(context.Background(), IdentityFor(r, userID), traits)
	if err != nil {
		return "", err
	}
	v, err := flags.GetFeatureValue("checkout_flow")
	if err != nil {
		return "", err
	}
	s, _ := v.(string)
	return s, nil
}
```

Wiring test: `GetIdentityFlags(ctx, "fm:slot_999:u1", traits)` returns `Failed to fetch flags with error: flagsmith: unexpected response from Flagsmith API: 409 Conflict`.

## Java (`com.flagsmith:flagsmith-java-client`)

Verified against `flagsmith-java-client` 8.6.0 and 7.4.3.

```java
import com.flagsmith.FlagsmithClient;
import com.flagsmith.config.FlagsmithConfig;
import com.flagsmith.config.Retry;
import com.flagsmith.models.Flags;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class FlagService {
  private static final Pattern SLOT = Pattern.compile("(?:^|;\\s*)fm_slot=(slot_\\d+)");

  private final FlagsmithClient client = FlagsmithClient.newBuilder()
      .setApiKey(System.getenv("FLAGSMITH_ENVIRONMENT_KEY"))
      .withConfiguration(FlagsmithConfig.newBuilder()
          .baseUri(System.getenv().getOrDefault("FLAGSMITH_API_URL", "http://flagmatrix:4001/api/v1/"))
          .retries(new Retry(0))   // a 409 will not change on retry
          .build())
      .build();   // do not enable local evaluation

  static String identityFor(String cookieHeader, String userId) {
    if (cookieHeader != null) {
      Matcher m = SLOT.matcher(cookieHeader);
      if (m.find()) return "fm:" + m.group(1) + ":" + userId;
    }
    return userId;
  }

  Object checkoutVariant(String cookieHeader, String userId) throws Exception {
    Flags flags = client.getIdentityFlags(identityFor(cookieHeader, userId), Map.of("plan", "free"));
    return flags.getFeatureValue("checkout_flow");
  }
}
```

Wiring test: `getIdentityFlags("fm:slot_999:u1", ...)` throws `com.flagsmith.exceptions.FlagsmithApiError: Failed to get feature flags.` If you call `setDefaultFlagValueFunction`, the error is swallowed and defaults are returned; see above. The Java client keeps non-daemon threads alive, so a standalone `main` needs `System.exit`.

## My backend sits behind another service

Only the service that calls Flagsmith needs the identity, but it must receive the slot. Forward either the `fm_slot` cookie or the computed identity (for example a header `x-user-identity: fm:slot_3:42`) from the edge service to the downstream service, and make sure no layer caches the response across slots. The browser sends the cookie to the origin of your app; if your API is on another origin, forward the cookie server-side or pass the slot explicitly.

## Should production use the shim?

Optional. Requests without a slot are forwarded unchanged, so production behaviour is the same, but you add one network hop and one more process on the request path. Recommended options:

- Point only staging or preview deployments at the shim.
- Or run the shim as a pass-through sidecar next to production (`docker run saadsurve1702/flagmatrix shim`) and keep it highly available like any proxy.

If the shim is down, SDK calls to it fail. A server-side SDK with a default-flag fallback keeps working with defaults; plan for that.
