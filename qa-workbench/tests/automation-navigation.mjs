export async function resumeCollection(page, id) {
  await page
    .getByRole("navigation", { name: "自动化导航" })
    .getByRole("button", { name: "继续编辑", exact: true })
    .click();
  await page
    .locator('[data-collection-id="' + id + '"]')
    .getByRole("button", { name: "继续编辑", exact: true })
    .click();
}
