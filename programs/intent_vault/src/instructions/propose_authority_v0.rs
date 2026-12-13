use anchor_lang::prelude::*;

use crate::constants::{PENDING_AUTHORITY_SEED, PROTOCOL_CONFIG_SEED};
use crate::errors::IntentError;
use crate::state::{AuthorityTransferProposedV0, PendingAuthorityV0, ProtocolConfigV0};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct ProposeAuthorityArgsV0 {
    pub new_authority: Pubkey,
}

/// Step 1 of 2 of an authority transfer. Only the current authority can propose; it pays the
/// `PendingAuthorityV0` rent and gets it back on accept or cancel. One transfer can be pending at a
/// time: to change the proposed key, cancel first (`init` fails while the PDA exists).
#[derive(Accounts)]
pub struct ProposeAuthorityV0<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        seeds = [PROTOCOL_CONFIG_SEED],
        bump = protocol_config.bump,
        has_one = authority @ IntentError::UnauthorizedAuthority,
    )]
    pub protocol_config: Account<'info, ProtocolConfigV0>,

    #[account(
        init,
        payer = authority,
        space = 8 + PendingAuthorityV0::INIT_SPACE,
        seeds = [PENDING_AUTHORITY_SEED, protocol_config.key().as_ref()],
        bump,
    )]
    pub pending_authority: Account<'info, PendingAuthorityV0>,

    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<ProposeAuthorityV0>, args: ProposeAuthorityArgsV0) -> Result<()> {
    require_keys_neq!(
        args.new_authority,
        Pubkey::default(),
        IntentError::InvalidPubkey
    );

    ctx.accounts
        .pending_authority
        .set_inner(PendingAuthorityV0 {
            config: ctx.accounts.protocol_config.key(),
            new_authority: args.new_authority,
            bump: ctx.bumps.pending_authority,
            _reserved: [0u8; 32],
        });

    emit!(AuthorityTransferProposedV0 {
        protocol_config: ctx.accounts.protocol_config.key(),
        authority: ctx.accounts.authority.key(),
        new_authority: args.new_authority,
    });
    msg!("authority transfer proposed");
    Ok(())
}
