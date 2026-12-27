// Run with playwright-cli run-code from the repository root. All responses are fixtures.
async page => {
  const origin = "https://watch.invalid/", prefix = "https://api.github.com/repos/example/widgets/";
  const key = "oss-triage.watch.v1", repo = "https://github.com/example/widgets/";
  const check = (ok,msg) => { if (!ok) throw Error(msg); };
  const btn = name => page.getByRole("button",{name,exact:true});
  const stored = () => page.evaluate(k=>localStorage.getItem(k),key);
  const toggle = page.locator("#watch-toggle");
  const note = page.locator(".comparison");
  let calls = 0, head = "a".repeat(40), partial = false, limited = false;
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
      ["pulls/"+number+"/reviews"]:[{id:12,user:{login:reviewer},commit_id:head,state:"COMMENTED"}],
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
    const raw = await stored();
    check(calls===first && JSON.parse(raw).length===1 && !/private/i.test(raw),"data minimization");
    await page.reload();
    check(first===calls,"background read");
    partial=true;
    await checkAll();
    await note.waitFor();
    check(await stored()===raw && !await toggle.count() && /incomplete/.test(await note.innerText()),"partial");
    partial=false; limited=true;
    await checkAll();
    await page.locator("#error").waitFor();
    check(await stored()===raw,"rate limit");
    limited=false; unknown=true;
    await checkAll();
    await note.waitFor();
    check(await stored()===raw,"missing reviewer data");
    unknown=false; head="b".repeat(40); result="failure"; reviewer="another-reviewer";
    await page.reload();
    const before = calls;
    await checkAll();
    await note.waitFor();
    const text = await note.innerText();
    check(calls-before===5 && text.includes("aaaaaaa → bbbbbbb") && text.includes("1 failed") &&
      text.includes("requested reviewers changed") && text.includes("Reviewers or review details changed"),text);
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=320),"mobile overflow");
    await page.reload();
    await checkAll();
    await note.waitFor();
    check((await note.innerText()).includes("No changes"),"stable result");
    job="another-job";
    await checkAll();
    await note.getByText(/Different check results/).waitFor();
    await save(9);
    await page.reload();
    const prior = calls;
    await checkAll();
    await btn("Refresh all").waitFor();
    check(calls-prior===10 && await page.locator(".queue-change").count()===2,"manual batch");
    for (const n of [10,11,12]) await save(n);
    await inspect("pull/13");
    await toggle.click();
    await page.locator(".watch-save").getByText(/Five PRs saved/).waitFor();
    check(JSON.parse(await stored()).length===5,"limit");
    await btn("Remove example/widgets#7").click();
    check(JSON.parse(await stored()).length===4,"remove");
    page.once("dialog",d=>d.dismiss());
    await btn("Clear saved history").click();
    check(JSON.parse(await stored()).length===4,"cancel clear");
    page.once("dialog",d=>d.accept());
    await btn("Clear saved history").click();
    check(!await stored() && await page.evaluate(()=>localStorage.getItem("other-app")==="keep"),"scoped clear");
    const bad = JSON.parse(raw);
    bad[0].url="https://invalid.invalid/pull/3";
    await page.evaluate(([k,v])=>localStorage.setItem(k,v),[key,JSON.stringify(bad)]);
    await page.reload();
    check(await btn("Check saved PRs").isDisabled() && !await page.locator("#saved-prs li").count(),"invalid storage");
    await page.evaluate(k=>localStorage.removeItem(k),key);
    await page.reload();
    await page.evaluate(()=>{ Storage.prototype.setItem=()=>{throw new Error("quota");}; });
    await inspect("pull/7");
    await toggle.click();
    await page.locator("#watchlist").getByText(/Watchlist was not updated/).waitFor();
    check(!await stored() && await toggle.innerText()==="Save PR on this device","quota");
    await page.evaluate(()=>{ Object.defineProperty(window,"localStorage",{get(){throw Error("blocked");}}); });
    await inspect("pull/9");
    check(await btn("Refresh results").isVisible() && !unexpected.length,"blocked storage or unexpected reads");
    return "PASS opt-in, reload, partial, rate limit, change signals, queue, limit, clear, invalid and blocked storage";
  } finally { await page.unroute("**/*",mock); }
}
