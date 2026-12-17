local project, config = arg[1], arg[2]
vim.cmd("filetype on")
dofile(config).setup()
vim.cmd.edit(vim.fs.joinpath(project, "src", "main.vibe"))
local buf = vim.api.nvim_get_current_buf()
assert(vim.bo[buf].filetype == "vibe")
assert(vim.wait(12000, function()
  for _, issue in ipairs(vim.diagnostic.get(buf)) do
    if tostring(issue.code) == "2322" and issue.lnum == 0 then return true end
  end
  return false
end, 50), "workspace server did not publish the authored TypeScript diagnostic")
print("workspace VibeLang language server published TS2322")
vim.cmd("qa!")
