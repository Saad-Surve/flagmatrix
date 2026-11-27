# Server-side SDKs

If your backend evaluates flags (server-rendered pages, API responses that depend on a flag), it must evaluate them through the shim for preview requests. Browser-only apps do not need this; see [browser-apps.md](browser-apps.md).

## Why

Each version FlagMatrix opens carries a slot cookie, `fm_slot=slot_3`. Your server reads it and asks Flagsmith for the flags of identity `fm:slot_3:<userId>`. The shim recognises that identity, replaces the traits with the version's persona traits, evaluates segments for real on a **transient** identity (nothing is stored), forces the flag variants for that version, and strips `metadata.experiment` so nothing counts as an experiment exposure.

## The three rules

1. **Point the SDK's API URL at the shim:** `http://flagmatrix:4001/api/v1/` (same compose network) or `http://<host>:4001/api/v1/`.
2. **When the request carries cookie `fm_slot`, use identity `fm:<slot>:<userId>`.** Otherwise use the normal user id. You do not need the persona traits: the shim overwrites them with the version's traits.
3. **Remote evaluation only, no caching for preview requests.** Do not use local evaluation, and do not serve preview requests from a flag cache (in Next.js, `cache: "no-store"`).

The shim passes requests without a slot straight through to Flagsmith, so normal users are unaffected.

## Node (`flagsmith-nodejs`)

```ts
import Flagsmith from "flagsmith-nodejs";

const flagsmith = new Flagsmith({
  environmentKey: process.env.FLAGSMITH_ENVIRONMENT_KEY!,
  apiUrl: process.env.FLAGSMITH_API_URL ?? "http://flagmatrix:4001/api/v1/",
  // enableLocalEvaluation must stay off (the default)
});

export function identityFor(cookieHeader: string | undefined, userId: string): string {
  const slot = /(?:^|;\s*)fm_slot=([a-z0-9_-]+)/i.exec(cookieHeader ?? "")?.[1];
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

## Python (`flagsmith`)

```python
import os, re
from flagsmith import Flagsmith

flagsmith = Flagsmith(
    environment_key=os.environ["FLAGSMITH_ENVIRONMENT_KEY"],
    api_url=os.environ.get("FLAGSMITH_API_URL", "http://flagmatrix:4001/api/v1/"),
    # enable_local_evaluation must stay False (the default)
)

_SLOT = re.compile(r"(?:^|;\s*)fm_slot=([A-Za-z0-9_-]+)")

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

## Go (`github.com/Flagsmith/flagsmith-go-client/v4`)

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

var slotRe = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)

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

Uncertain: the Go client's API has changed between major versions. The names above (`NewClient`, `WithBaseURL`, `GetIdentityFlags(ctx, identifier, traits)`, `Trait{TraitKey, TraitValue}`) follow the v4 documentation as written when these docs were drafted and were not compiled here. Check the signatures against the version you install; the three rules are what matter.

## Java (`com.flagsmith:flagsmith-java-client`)

```java
import com.flagsmith.FlagsmithClient;
import com.flagsmith.config.FlagsmithConfig;
import com.flagsmith.models.Flags;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class FlagService {
  private static final Pattern SLOT = Pattern.compile("(?:^|;\\s*)fm_slot=([A-Za-z0-9_-]+)");

  private final FlagsmithClient client = FlagsmithClient.newBuilder()
      .setApiKey(System.getenv("FLAGSMITH_ENVIRONMENT_KEY"))
      .withConfiguration(FlagsmithConfig.newBuilder()
          .baseUri(System.getenv().getOrDefault("FLAGSMITH_API_URL", "http://flagmatrix:4001/api/v1/"))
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

Uncertain: Java builder method names (`setApiKey`, `baseUri`) and the `Map` overload of `getIdentityFlags` vary slightly between client versions. Verify against the version you use.

## My backend sits behind another service

Only the service that calls Flagsmith needs the identity, but it must receive the slot. Forward either the `fm_slot` cookie or the computed identity (for example a header `x-user-identity: fm:slot_3:42`) from the edge service to the downstream service, and make sure no layer caches the response across slots. The browser sends the cookie to the origin of your app; if your API is on another origin, forward the cookie server-side or pass the slot explicitly.

## Should production use the shim?

Optional. Requests without a slot are forwarded unchanged, so production behaviour is the same, but you add one network hop and one more process on the request path. Recommended options:

- Point only staging or preview deployments at the shim.
- Or run the shim as a pass-through sidecar next to production (`docker run flagmatrix/flagmatrix shim`) and keep it highly available like any proxy.

If the shim is down, SDK calls to it fail. A server-side SDK with a default-flag fallback keeps working with defaults; plan for that.
