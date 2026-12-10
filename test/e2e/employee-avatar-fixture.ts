import type { BrowserContext, Page } from "@playwright/test";

export const employeeAvatarOrigin = "https://avatar.example.test";

export async function stubEmployeeAvatars(target: BrowserContext | Page) {
  await target.route(`${employeeAvatarOrigin}/**`, (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="#3165a8"/></svg>',
    }),
  );
}
