export async function chooseChain(page, key) {
  await page.getByRole("button", { name: "切换业务链路", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "切换业务链路" });
  await picker.locator('[data-chain="' + key + '"]').click();
  await picker.waitFor({ state: "hidden" });
}
export async function resumeCollection(page, id) {
  await page
    .getByRole("navigation", { name: "自动化导航" })
    .getByRole("button", { name: "集合与草稿", exact: true })
    .click();
  const row = page.locator('[data-collection-id="' + id + '"]');
  if (
    !(await row.count()) &&
    (await page
      .getByRole("button", { name: "查看全部链路", exact: true })
      .isVisible())
  )
    await page
      .getByRole("button", { name: "查看全部链路", exact: true })
      .click();
  await row.getByRole("button", { name: "继续编辑", exact: true }).click();
}
