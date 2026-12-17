-- VibeLang for Neovim 0.10+ using its built-in LSP client.
local M = {}

local typescript_filetypes = { "typescript", "typescriptreact", "javascript", "javascriptreact" }

-- esc_command walks upward from start_dir for node_modules/.bin/vibelang
-- (matching hoisted workspace installs) before falling back to PATH.
local function esc_command(start_dir)
  local dir = start_dir
  while dir and dir ~= "" do
    local local_esc = vim.fs.joinpath(dir, "node_modules", ".bin", "vibelang")
    if vim.fn.executable(local_esc) == 1 then
      return local_esc
    end
    local parent = vim.fs.dirname(dir)
    if not parent or parent == dir then
      break
    end
    dir = parent
  end
  return "vibelang"
end

function M.setup(opts)
  opts = opts or {}
  vim.filetype.add({ extension = { vibe = "vibe" } })
  vim.treesitter.language.register("typescript", "vibe")
  local filetypes = { "vibe" }
  if opts.typescript then
    vim.list_extend(filetypes, typescript_filetypes)
  end
  vim.api.nvim_create_autocmd("FileType", {
    group = vim.api.nvim_create_augroup("vibelang", { clear = true }),
    pattern = filetypes,
    callback = function(args)
      local filetype = vim.bo[args.buf].filetype
      if filetype == "vibe" and not pcall(vim.treesitter.start, args.buf, "typescript") then
        vim.bo[args.buf].syntax = "typescript"
      end
      local bufname = vim.api.nvim_buf_get_name(args.buf)
      local bufdir = bufname ~= "" and vim.fs.dirname(bufname) or nil
      local root = vim.fs.root(args.buf, { "vibe.config.json", "tsconfig.json", "package.json", ".git" })
      vim.lsp.start({
        name = "vibelang",
        cmd = { opts.cmd or esc_command(bufdir or root), "--lsp", "--stdio" },
        root_dir = root,
      }, { bufnr = args.buf })
    end,
  })
end

return M
