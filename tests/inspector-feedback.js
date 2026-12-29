// Run from the repository root with playwright-cli run-code. All data is fictional.
async page => {
  const origin = "https://feedback.invalid/";
  const repo = "https://github.com/example/widgets/";
  const api = "https://api.github.com/repos/example/widgets/";
  const sha = "a".repeat(40);
  const template = "Public PR link (optional): ___\nI planned to ___.\nThe inspector suggested ___.\nI decided to ___ because ___.";
  const expect = (ok, message) => { if (!ok) throw Error(message); };
  const calls = [];
  const mock = route => {
    const url = route.request().url();
    if (url === origin) return route.fulfill({path:"docs/oss-triage/index.html",contentType:"text/html"});
    calls.push(url);
    if (!url.startsWith(api)) return route.abort();
    const path = url.slice(api.length).split("?")[0];
    const data = {
      "issues/8": {number:8,title:"Example issue",state:"open",assignees:[]},
      "issues/8/timeline": [],
      "pulls/7": {number:7,title:"Example change",state:"open",head:{sha,ref:"feature"},
        base:{ref:"main"},requested_reviewers:[],requested_teams:[],mergeable:true,mergeable_state:"clean"},
      "pulls/7/reviews": [],
      ["commits/"+sha+"/check-runs"]: {total_count:0,check_runs:[]},
      ["commits/"+sha+"/status"]: {sha,total_count:0,statuses:[]}
    };
    data["pulls/9"] = {...data["pulls/7"],number:9,title:"Newer change"};
    data["pulls/9/reviews"] = [];
    if (!(path in data)) return route.abort();
    return route.fulfill({headers:{"access-control-allow-origin":"*"},json:data[path]});
  };
  const button = name => page.getByRole("button",{name,exact:true});
  const control = button("Copy feedback template");
  const inspect = async path => {
    await page.locator("#target").fill(repo+path);
    await button("Inspect").click();
    await page.getByText(path === "issues/8" ? "Example issue" : "Example change",{exact:true}).waitFor();
  };
  await page.route("**/*",mock);
  try {
    await page.setViewportSize({width:320,height:740});
    await page.goto(origin);
    for (const sample of ["pull","issues","queue"]) {
      await page.locator('[data-sample="'+sample+'"]').click();
      expect(!await control.count(),"Template in demo");
    }
    await inspect("issues/8");
    expect(!await control.count(),"Template in issue");
    await inspect("pull/7");
    await control.waitFor();
    const share = page.getByRole("link",{name:"Share feedback on GitHub",exact:true});
    expect(await share.getAttribute("href") === "https://github.com/LarryHu0217/oss-triage/issues/1","Share URL");
    expect(await button("Copy summary").count() === 1,"Summary missing");
    const before = calls.length;
    for (const target of [control,share]) {
      const rect = await target.boundingBox();
      expect(rect.x >= 0 && rect.x + rect.width <= 320,"Clipped feedback action");
    }
    await share.focus();
    await page.keyboard.press("Shift+Tab");
    expect(await control.evaluate(el => el === document.activeElement),"Keyboard order");
    await page.evaluate(() => Object.defineProperty(navigator,"clipboard",{configurable:true,
      value:{writeText:text => new Promise(resolve => { window.finishCopy = () => resolve(); window.copied = text; })}}));
    await page.keyboard.press("Enter");
    const notice = page.locator("#notice");
    expect(await page.evaluate(() => window.copied) === template,"Template mismatch");
    expect(!/copied/i.test(await notice.textContent()),"Premature confirmation");
    await page.evaluate(() => window.finishCopy());
    expect(await notice.textContent() === "Feedback template copied.","Confirmation missing");
    await control.waitFor();
    for (const denied of [true,false]) {
      await page.evaluate(deny => Object.defineProperty(navigator,"clipboard",
        {configurable:true,value:deny ? {writeText:async () => { throw Error("Denied"); }} : undefined}),denied);
      await control.click();
      const area = page.locator("#fallback textarea");
      await area.waitFor();
      expect(await area.inputValue() === template && await area.evaluate(el =>
        el.selectionStart === 0 && el.selectionEnd === el.value.length),"Manual copy failed");
      await page.keyboard.press("Escape");
      await area.waitFor({state:"hidden"});
    }
    expect(calls.length === before,"Copy made a request");
    const input = page.locator("#target");
    await input.fill(repo+"pull/x");
    await input.press("Enter");
    await page.locator("#error").waitFor();
    expect(await input.getAttribute("aria-invalid") === "true" &&
      await input.evaluate(el => el === document.activeElement),"Focus invalid input");
    expect(!await control.count() && !await button("Copy summary").count(),"Stale PR actions");
    await input.fill(repo+"pull/7");
    expect(!await page.locator("#report").innerText() && !await notice.textContent() &&
      !(await page.locator("#cli-example").textContent()).includes("widgets#7"),"Stale PR while correcting");
    expect(calls.length === before,"Invalid input made a request");
    await input.press("Enter");
    await control.waitFor();
    expect(!await input.getAttribute("aria-invalid") && calls.length > before,"Retry failed");
    // Deliver a completed scan after cancellation, regardless of network abort behavior.
    for (const next of ["pull/x","pull/9"]) {
      await page.evaluate(() => {
        const scan = Triage.scan;
        Triage.scan = async (...args) => {
          Triage.scan = scan;
          const rows = await scan(...args);
          await new Promise(resolve => { window.releasePR = resolve; });
          return rows;
        };
      });
      await input.fill(repo+"pull/7");
      await input.press("Enter");
      await page.waitForFunction(() => !!window.releasePR);
      expect((await notice.textContent()).includes("#7"),"Expected pending PR");
      await input.fill(repo+next);
      await input.press("Enter");
      const invalid = next === "pull/x";
      const expected = invalid ? page.locator("#error") : page.getByText("Newer change",{exact:true});
      await expected.waitFor();
      await page.evaluate(() => { window.releasePR(); delete window.releasePR; });
      expect(await expected.isVisible() && await button("Inspect").isEnabled(),"Late PR replaced newer state");
      if (invalid) {
        expect(!await notice.textContent(),"Cancelled PR still announced as checking");
        expect(!await page.locator("#report").innerText(),"Late PR replaced the input error");
      } else {
        expect((await notice.textContent()).includes("Newer change") &&
          (await page.locator("#cli-example").textContent()).includes("widgets#9"),"Wrong PR after retry");
      }
    }
    return "PASS cancelled PR, invalid submission and retry, blank template, confirmation, manual copy, keyboard, 320px, issue and demo exclusions";
  } finally {
    await page.unroute("**/*",mock);
  }
};
