// Run with playwright-cli run-code from the repository root. All responses are fixtures.
async page => {
  const origin = "https://watch.invalid/", prefix = "https://api.github.com/repos/example/widgets/";
  const key = "oss-triage.watch.v1", repo = "https://github.com/example/widgets/";
  const check = (ok,msg) => { if (!ok) throw Error(msg); };
  const btn = name => page.getByRole("button",{name,exact:true});
  const stored = () => page.evaluate(k=>localStorage.getItem(k),key);
  const toggle = page.locator("#watch-toggle");
  const note = page.locator(".comparison");
  let reviewId=12; let calls = 0, head = "a".repeat(40), partial = false, limited = false;
  let result = "success", reviewer = "private-reader", job = "private-job", unknown = false;
  const unexpected = [];
  const mock = route => {
    const url = route.request().url().split("?")[0];
    if (url === origin) return route.fulfill({path:"docs/oss-triage/index.html",contentType:"text/html"});
    if (!url.startsWith(prefix) || route.request().method() !== "GET") {
      unexpected.push(url); return route.abort();
    }
    ++calls;
    const headers = {"access-control-allow-origin":"*"};
    const path = url.slice(prefix.length);
    const number = Number(path.split("/")[1]);
    if (limited) return route.fulfill({headers,status:429});
    if (partial && path.endsWith("/reviews")) return route.fulfill({headers,status:503});
    const data = {
      ["pulls/"+number]:{number,title:"Private title "+number,state:"open",head:{sha:head,ref:"private-branch"},
        base:{ref:"main"},requested_teams:[],requested_reviewers:unknown ? undefined : [{login:reviewer}],
        mergeable:true,mergeable_state:"clean"},
      ["pulls/"+number+"/reviews"]:[{id:reviewId,user:{login:reviewer},commit_id:head,state:"COMMENTED"}],
      ["commits/"+head+"/check-runs"]:{total_count:0,check_runs:[]},
      ["commits/"+head+"/status"]:{sha:head,total_count:1,statuses:[{id:1,context:job,state:result}]},
      "issues/8":{number:8,title:"Issue",state:"open",assignees:[]},
      "issues/8/timeline":[]
    };
    if (!(path in data)) { unexpected.push(path); return route.abort(); }
    return route.fulfill({headers,json:data[path]});
  };
  const inspect = async path => {
    await page.locator("#target").fill(repo+path);
    await btn("Inspect").click();
    await btn("Refresh results").waitFor();
  };
  const save = async n => {
    await inspect("pull/"+n);
    await toggle.focus();
    await toggle.press("Enter");
    await btn("Remove from watchlist").waitFor();
  };
  const checkAll = async () => {
    if (!await btn("Check saved PRs").isVisible()) await page.locator("#watch-count").click();
    await btn("Check saved PRs").click();
  };
  await page.route("**/*",mock);
  try {
    await page.setViewportSize({width:320,height:740});
    await page.goto(origin);
    await page.evaluate(()=>localStorage.setItem("other-app","keep"));
    await page.locator('[data-sample="pull"]').click();
    check(!await toggle.count() && !await stored() && !calls,"demo");
    await inspect("issues/8");
    check(!await toggle.count() && !await stored(),"issue");
    await inspect("pull/7");
    check(!await stored(),"no opt-in");
    const first = calls;
    await toggle.click();
    await btn("Remove from watchlist").waitFor();
    reviewId=13;
    await page.reload();
    await inspect("pull/7");
    check((await note.innerText()).includes("Review activity changed"),"missing change");
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"overflow");
    await inspect("pull/7");
    check((await note.innerText()).includes("No changes"),"repeated alert");
  } finally { await page.unroute("**/*",mock); }
}
