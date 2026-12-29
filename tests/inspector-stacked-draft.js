// Run from the repository root with playwright-cli run-code.
async page => {
  const origin = "https://stacked-draft.invalid/";
  const repo = "https://github.com/manuj-hash/VIYAN-/pull/";
  const api = "https://api.github.com/repos/manuj-hash/VIYAN-/";
  const branch = "feature/official-feed-collector-rebased";
  const head = {6:"e1f4113dece93f3d3283a02a1c539d3dd9685620",8:"92992538e95b0e8f082780b972ef49fc0ae058bb",9:"c".repeat(40)};
  const calls = [], unexpected = [];
  const expect = (condition, message) => { if (!condition) throw Error(message); };
  let mode = "stack";
  const mock = route => {
    const url = route.request().url();
    if (url === origin) return route.fulfill({path:"docs/oss-triage/index.html",contentType:"text/html"});
    const path = url.startsWith(api) && url.slice(api.length).split("?")[0];
    let data;
    if (route.request().method() === "GET" && path) {
      calls.push(path);
      const number = Number(path.split("/")[1]);
      if (path === "pulls/" + number && head[number]) {
        const dependent = number === 8;
        data = {
          number, title:dependent ? "Discover reviewable links" : "Rebase the collector",
          state:"open", draft:mode !== "open", mergeable:true, mergeable_state:"clean",
          base:{ref:dependent ? branch : "main", repo:dependent && mode === "missing" ? null : {id:42}},
          head:{sha:head[number], ref:dependent ? "feature/links" : branch,
            repo:{id:!dependent && mode === "fork" ? 43 : 42}},
          requested_reviewers:[], requested_teams:[]
        };
      } else if (path.endsWith("/reviews") || path.endsWith("/comments")) data = [];
      else if (path.endsWith("/check-runs")) data = {total_count:1,check_runs:[
        {id:101,name:"collector",head_sha:path.split("/")[1],status:"completed",conclusion:"success"}
      ]};
      else if (path === "actions/runs") data = {total_count:0,workflow_runs:[]};
      else if (path.endsWith("/status")) data = {sha:path.split("/")[1],total_count:0,statuses:[]};
    }
    if (data) return route.fulfill({json:data,headers:{"access-control-allow-origin":"*"}});
    unexpected.push(url);
    return route.abort();
  };
  await page.route("**/*",mock);
  try {
    await page.setViewportSize({width:320,height:900});
    await page.goto(origin);
    const button = name => page.getByRole("button",{name,exact:true});
    const baseLink = page.getByRole("link",{name:"PR #6",exact:true});
    const draft = page.locator(".queue-row").filter({hasText:"#8"});
    for (const variant of ["stack","fork","missing","ambiguous","open"]) {
      mode = variant;
      const nums = variant === "ambiguous" ? [8,6,9] : [8,6];
      calls.length = 0;
      await page.locator("#target").fill(nums.map(n=>repo+n).join("\n"));
      await button("Inspect").click();
      await button("Refresh all").waitFor();
      expect(calls.length === 6*nums.length - (mode === "missing" ? 1 : 0),"Dependency hint made extra API reads");
      const ids = await page.locator(".queue-id").allTextContents();
      expect(ids.join("|") === nums.map(n=>"manuj-hash/VIYAN- #"+n).join("|"),"Queue order changed");
      expect(await baseLink.count() === (variant === "stack" ? 1 : 0),"Incorrect hint for " + variant);
      if (variant === "stack") {
        expect(await baseLink.getAttribute("href") === repo+"6","Wrong base PR URL");
        expect(await draft.evaluate(row=>row.nextElementSibling?.textContent === "Targets the branch from PR #6."),
          "Hint is not attached to the dependent row");
        expect(await draft.getByText("Merge requirements unverified",{exact:true}).count() === 1,"Merge warning lost");
        expect(await page.getByText("1/1 passed",{exact:true}).count() === 2,"Visible CI count changed");
        await draft.focus();
        await page.keyboard.press("Tab");
        expect(await baseLink.evaluate(a=>a===document.activeElement),"Base link is not independently keyboard accessible");
        expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"Queue overflows at 320px");
        await draft.click();
        expect(await page.locator("aside").getByText("Review this draft",{exact:true}).count() === 1,
          "Draft action changed");
        await button("Back to queue").click();
      }
      expect(await button("Check merge order").count() === (variant === "open" ? 1 : 0),
        "Existing conversation check availability changed");
    }
    expect(!unexpected.length,"Unexpected request: "+unexpected.join(", "));
    return "PASS green stacked drafts, fork, missing and ambiguous base, non-drafts, keyboard and 320px";
  } finally {
    await page.unroute("**/*",mock);
  }
};
