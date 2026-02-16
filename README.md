# magicblock-er-vrf

## Inspect macro-expanded code (`#[commit]` injected fields)

Use this when you want to verify fields added by macros (for example `magic_context` and `magic_program` on `Undelegate`).

1. Install once:
   ```bash
   cargo install cargo-expand
   ```
2. Enter the program crate:
   ```bash
   cd /home/fc/tb3/week2/magicblock-er-vrf/programs/er-state-account
   ```
3. Expand only the target item:
   ```bash
   cargo expand --lib instructions::undelegate::Undelegate
   ```
4. (Optional) Expand full lib and filter relevant lines:
   ```bash
   cargo expand --lib | rg "struct Undelegate|magic_context|magic_program" -n -C 4
   ```
   If `rg` is not installed (exit code `127`), use:
   ```bash
   cargo expand --lib | grep -nE "struct Undelegate|magic_context|magic_program"
   ```
5. (Optional) Save expanded output for inspection:
   ```bash
   cargo expand --lib instructions::undelegate::Undelegate > /tmp/undelegate.expanded.rs
   ```

### Expected expanded struct (excerpt)

```rust
pub struct Undelegate<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(mut, seeds = [b"user", user.key().as_ref()], bump = user_account.bump)]
    pub user_account: Account<'info, UserAccount>,
    pub magic_program: Program<'info, ephemeral_rollups_sdk::anchor::MagicProgram>,
    #[account(mut, address = ephemeral_rollups_sdk::consts::MAGIC_CONTEXT_ID)]
    /// CHECK:
    pub magic_context: AccountInfo<'info>,
}
```

