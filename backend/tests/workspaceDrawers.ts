import type { Page } from "playwright";
import type { PrismaClient } from "@prisma/client";
import { expect } from "vitest";

export async function checkDrawers(
  page: Page,
  origin: string,
  db: PrismaClient,
  userId: string,
  email:string, password:string,
) {
  const resume = await db.resume.create({
    data: { userId, title: "Practice CV" },
  });
  const version = await db.resumeVersion.create({
    data: {
      userId,
      resumeId: resume.id,
      versionNumber: 1,
      originalFileName: "practice.pdf",
      fileType: "PDF",
      mimeType: "application/pdf",
      fileSizeBytes: 1024,
      storageKey: "test-only-drawer",
      extractedText: "Software Engineer",
    },
  });
  await db.resume.update({
    where: { id: resume.id },
    data: { activeVersionId: version.id },
  });
  const url = "https://example.invalid/job";
  const source = await db.jobSource.create({
    data: { baseUrl: url, type: "GREENHOUSE", name: "Example" },
  });
  const job = await db.job.create({
    data: {
      sourceId: source.id,
      externalId: "test",
      title: "Software Engineer",
      importedCompany: "Practice",
      location: "India",
      sourcePlatform: "GREENHOUSE",
      fingerprint: "drawer-test",
      description: "Build software with the engineering team.",
      applyUrl: url,
      jobUrl: url,
    },
  });
  const pair = { userId, jobId: job.id };
  await db.application.create({ data: { ...pair, applyUrl: url } });
  await db.jobMatch.create({
    data: {
      ...pair,
      score: 90,
      skillMatchPct: 90,
      experienceMatch: true,
      locationMatch: true,
      salaryMatch: true,
      explanation: "Strong engineering skills",
      recommendation: "STRONG_MATCH",
    },
  });
  await page.route("**/api/v1/interview/analytics", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 350));
    await route.continue();
  });
  const sheet = page.locator("dialog.side-sheet[open]");
  const cases = [
    ["dashboard", "Dashboard actions & export"],
    ["dashboard", "Skill gaps & activity"],
    ["jobs", "Search & filters"],
    ["jobs", "View details"],
    ["jobs", "Selection and export"],
    ["admin", "User filters and totals"],
    ["interview/questions", "Search and filter questions"],
    ["interview/analytics", "Practice allowances"],
    ["interview/coding", "Choose practice topic"],
    ["interview/companies", "Company and role settings"],
    ["matches", "Search & filters"],
    ["matches", "View details"],
    ["applications", "Search & filters"],
    ["applications", "Software Engineer"],
    ["resumes", "More actions"],
    ["resumes", "Version tools"],
    ["profile", "Profile sections"],
    ["settings", "Delete account"],
    ["settings", "Password security"],
    ["settings", "Workspace and practice preferences"],
    ["preferences", "Company & keyword exclusions"],
    ["billing", "Ledger & credit rules"],
    ["admin", "Activity logs"],
    ["admin", "Manage access"],
    ["interview/questions?bookmarked=1&topic=SQL", "Open Interview Prep menu"],
  ] as const;
  let exits = 0;
  await page.route("**/api/v1/auth/logout", (route) => {
    exits++;
    return route.fulfill({ json: { success: true, data: {} } });
  });
  const failures: string[] = [];
  page.setDefaultTimeout(6000);
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
    await page.goto(origin + "/dashboard");
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const rail = page.locator("aside:visible");
    const workspace = page.locator(".pilot-workspace");
    const theme = async (name: string) => {
      await page.getByRole("button", { name: /^Theme:/ }).click();
      await page.getByRole("menuitemradio", { name, exact: true }).click();
      await button("Theme: " + name.toLowerCase()).waitFor();
    };
    await theme("Dark");
    await page.reload();
    await button("Theme: dark").waitFor();
    await page.locator("html.dark").waitFor();
    await page.getByText("Daily activity", { exact: true }).first().waitFor();
    if (process.env.UI_PREVIEW)
      await page.screenshot({
        path: "../test-results/interview/dark-" + width + ".png",
      });
    await button("Plan and usage").click();
    await sheet.getByText("Plan & live usage meter").waitFor();
    expect(
      await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    await sheet.getByRole("button", { name: "Near limit" }).click();
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "hidden" });
    expect(await rail.locator(".quota-list").count()).toBe(0);
    const before = exits;
    await button("Account menu").click();
    const dialog = page.waitForEvent("dialog");
    const click = page.getByRole("menuitem", { name: "Logout" }).click();
    const prompt = await dialog;
    const question = prompt.message();
    await prompt.dismiss();
    await click;
    expect(question).toBe("Are you sure you want to log out?");
    expect(exits).toBe(before);
    if (width === 390) await button("Open navigation").click();
    else await button("Expand sidebar").press("Enter");
    await rail.getByRole("button", { name: "Interview Prep" }).click();
    await sheet.getByText("Open in full view").waitFor();
    expect(
      await rail.locator('[aria-label="Interview Prep menu"]').count(),
    ).toBe(0);
    expect(
      Math.abs(
        (await sheet.evaluate((el) => el.getBoundingClientRect().right)) -
          width,
      ),
    ).toBeLessThan(2);
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "hidden" });
    await theme("Light");
    await page.locator("html:not(.dark)").waitFor();
    await page.goto(origin + "/settings");
    const leave = page.locator("main").getByRole("button", { name: "Logout" });
    await leave.click();
    await sheet.getByText("Are you sure you want to log out?").waitFor();
    expect(exits).toBe(before);
    const logoutResponse=page.waitForResponse("**/api/v1/auth/logout");
    await sheet.getByText("Confirm").click();
    expect((await logoutResponse).ok()).toBe(true);
    await page.waitForURL("**/login");
    expect(exits).toBe(before + 1);
    expect(await workspace.count()).toBe(0);
    // A reload after logout must not silently reinstate the stubbed cookie session.
    await page.reload();
    await page.locator('input[name="email"]').fill(email);
    await page.locator('input[name="password"]').fill(password);
    await page.getByRole("button",{name:"Sign in",exact:true}).click();
    await page.waitForURL("**/dashboard");
        for (const [path, name] of cases) {
      if (!page.url().endsWith("/" + path))
        await page.goto(origin + "/" + path);
      // These controls are now inline. Exercise the actual form/navigation on both viewports.
      const inline = async () => {
        if (name === "User filters and totals") {
          const plan = page.getByLabel("Filter by plan");
          await plan.selectOption("PRO");
          await button("Reset filters").click();
          expect(await plan.inputValue()).toBe("");
        } else if (name === "Practice allowances") {
          await page
            .getByText(/plan allowances .*daily unless stated/i)
            .waitFor();
        } else if (name === "Choose practice topic") {
          const topics = page.getByRole("combobox", { name: /Practice topic/ });
          await topics.selectOption({ index: 1 });
          expect(
            await topics.evaluate(
              (el) => (el as HTMLSelectElement).selectedIndex,
            ),
          ).toBe(1);
        } else if (name === "Company and role settings") {
          await page
            .getByRole("combobox", { name: /Company/ })
            .selectOption({ label: "Custom" });
          await page.getByLabel("Company name").fill("Example");
          await page
            .getByRole("textbox", { name: "Role", exact: true })
            .fill("Developer");
          await page
            .getByRole("link", { name: /Start a mock for Example/ })
            .waitFor();
        } else if (name === "Profile sections") {
          await page
            .getByRole("navigation", { name })
            .getByRole("link", { name: /Skills/ })
            .click();
          expect(new URL(page.url()).hash).toBe("#profile-skills");
        } else if (name === "Password security") {
          await page.getByRole("heading", { name }).waitFor();
          expect(
            await page.locator("main input[type=password]").count(),
          ).toBeGreaterThanOrEqual(2);
        } else if (name === "Workspace and practice preferences") {
          for (const title of [
            "Workspace preferences",
            "Interview preferences",
          ])
            await page.getByRole("heading", { name: title }).waitFor();
        } else return false;
        return true;
      };
      const trigger = page
        .getByRole("button", { name: new RegExp(name, "i") })
        .first();
      try {
        if (await inline()) {
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBe(true);
          continue;
        }
        if (name === "Version tools")
          await page
            .getByRole("button", { name: "Review", exact: true })
            .first()
            .click();
        if (path === "dashboard" && width === 1366) {
          await page.mouse.move(500, 200);
          const background = () =>
            trigger.evaluate((el) => getComputedStyle(el).backgroundColor);
          const normal = await background();
          await trigger.hover();
          await expect.poll(background).not.toBe(normal);
          await page.mouse.move(500, 200);
        }
        if (name === "Search & filters") expect(await sheet.count()).toBe(0);
        await trigger.focus();
        await trigger.press("Enter");
        await sheet.waitFor();
        if (path === "dashboard") {
          expect(
            await sheet.evaluate((el) => {
              const a = document.activeElement;
              return (
                a &&
                el.contains(a) &&
                a.matches(":focus-visible") &&
                getComputedStyle(a).outlineStyle !== "none"
              );
            }),
          ).toBe(true);
        }
        if (name === "Selection and export")
          await sheet.getByText("Select page").waitFor();
        if (name === "Open Interview Prep menu") {
          await sheet.getByText(/Checking topics/).waitFor();
          await sheet.getByRole("button", { name: "Reset filters" }).click();
          expect(new URL(page.url()).search).toBe("");
          await sheet.getByRole("searchbox").fill("Coding");
          await sheet.getByRole("button", { name: "Pin Coding" }).click();
          await page.keyboard.press("Alt+i");
          await sheet.waitFor({ state: "hidden" });
          await page.keyboard.press("Alt+i");
          await sheet.waitFor();
          expect(await sheet.getByRole("searchbox").inputValue()).toBe("");
        }
        if (path === "billing") {
          await page.route(
            "**/api/v1/billing/overview",
            async (route) => {
              await new Promise((resolve) => setTimeout(resolve, 300));
              await route.continue();
            },
            { times: 1 },
          );
          await sheet.getByRole("button", { name: "Refresh ledger" }).click();
          await sheet.getByText("Updating ledger…").waitFor();
          await sheet.getByRole("button", { name: "Refresh ledger" }).waitFor();
        }
        if (path === "jobs" && name === "Search & filters") {
          await sheet.getByLabel("Include expired").check();
          if (process.env.UI_PREVIEW)
            await page.screenshot({
              path: "../test-results/interview/filter-" + width + ".png",
            });
        }
        if (path === "admin" && name === "Activity logs")
          await sheet.getByText("Filter activity").waitFor();
        if (name === "Dashboard actions & export") {
          const download = page.waitForEvent("download");
          await sheet.getByRole("button", { name: /Export CSV/ }).click();
          await download;
          await sheet.locator("header button:enabled").waitFor();
        }
        await sheet.locator("header button").first().focus();
        await page.keyboard.press("Shift+Tab");
        expect(
          await sheet.evaluate((el) => el.contains(document.activeElement)),
        ).toBe(true);
        await page.keyboard.press("Tab");
        expect(
          await sheet.evaluate((el) => el.contains(document.activeElement)),
        ).toBe(true);
        expect(
          await sheet.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth + 1 &&
              document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        if (width > 700) await page.mouse.click(500, 200);
        else await page.keyboard.press("Escape");
        await sheet.waitFor({ state: "hidden" });
        if (await trigger.count())
          expect(
            await trigger.evaluate((el) => el === document.activeElement),
          ).toBe(true);
      } catch (error) {
        failures.push(
          [
            width,
            path,
            name,
            String(error).slice(0, 850),
            error instanceof Error ? error.stack?.split("\n")[1] : "",
          ].join(" "),
        );
        console.log(failures.at(-1));
        await page.goto("about:blank");
      }
    }
  }
  expect(failures).toEqual([]);
}
