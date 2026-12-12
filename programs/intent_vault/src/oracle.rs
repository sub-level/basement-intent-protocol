use anchor_lang::prelude::*;
use anchor_lang::solana_program::ed25519_program;
use anchor_lang::solana_program::sysvar::instructions::{
    load_current_index_checked, load_instruction_at_checked,
};

use crate::constants::{ATTESTATION_DOMAIN, ATTESTATION_MESSAGE_LEN};
use crate::errors::IntentError;
use crate::state::MarketAttestationV1;

/// Serializes the exact domain-separated byte payload that the CoinGecko attester signs.
/// Binding `program_id`, `intent_pubkey`, `asset_id_hash`, `timestamp`, and the attester's
/// per-intent `sequence` ensures a signature for one intent or program cannot be replayed on any
/// other, and lets the program detect a withheld reading (a gap in the sequence).
pub fn serialize_attestation_message(
    program_id: &Pubkey,
    intent_pubkey: &Pubkey,
    asset_id_hash: &[u8; 32],
    attestation: &MarketAttestationV1,
) -> [u8; ATTESTATION_MESSAGE_LEN] {
    let mut msg = [0u8; ATTESTATION_MESSAGE_LEN];
    let mut offset = 0usize;

    msg[offset..offset + ATTESTATION_DOMAIN.len()].copy_from_slice(ATTESTATION_DOMAIN);
    offset += ATTESTATION_DOMAIN.len();

    msg[offset..offset + 32].copy_from_slice(program_id.as_ref());
    offset += 32;

    msg[offset..offset + 32].copy_from_slice(intent_pubkey.as_ref());
    offset += 32;

    msg[offset..offset + 32].copy_from_slice(asset_id_hash);
    offset += 32;

    msg[offset..offset + 8].copy_from_slice(&attestation.price_e8.to_le_bytes());
    offset += 8;

    msg[offset..offset + 8].copy_from_slice(&attestation.pool_liquidity_usd_e2.to_le_bytes());
    offset += 8;

    msg[offset..offset + 2].copy_from_slice(&attestation.top10_holder_bps.to_le_bytes());
    offset += 2;

    msg[offset] = attestation.security_flags;
    offset += 1;

    msg[offset..offset + 8].copy_from_slice(&attestation.timestamp.to_le_bytes());
    offset += 8;

    msg[offset..offset + 8].copy_from_slice(&attestation.sequence.to_le_bytes());
    offset += 8;

    msg[offset..offset + 8].copy_from_slice(&attestation.source_updated_at.to_le_bytes());

    msg
}

/// Verifies that the immediately preceding transaction instruction is a valid Solana
/// Ed25519 precompile verification signed by `expected_attester` over `expected_message`.
///
/// Ed25519 instruction data layout (single signature, inline data):
/// - [0]: num_signatures (u8) == 1
/// - [1]: padding (u8) == 0
/// - [2..4]: signature_offset (u16 LE)
/// - [4..6]: signature_instruction_index (u16 LE) == u16::MAX (current ix)
/// - [6..8]: public_key_offset (u16 LE)
/// - [8..10]: public_key_instruction_index (u16 LE) == u16::MAX (current ix)
/// - [10..12]: message_data_offset (u16 LE)
/// - [12..14]: message_data_size (u16 LE) == ATTESTATION_MESSAGE_LEN
/// - [14..16]: message_instruction_index (u16 LE) == u16::MAX (current ix)
pub fn verify_ed25519_attestation(
    instructions_sysvar: &AccountInfo,
    expected_attester: &Pubkey,
    expected_message: &[u8; ATTESTATION_MESSAGE_LEN],
) -> Result<()> {
    let current_index = load_current_index_checked(instructions_sysvar)
        .map_err(|_| error!(IntentError::InvalidEd25519Instruction))?;
    require_gt!(current_index, 0, IntentError::InvalidEd25519Instruction);

    let ed25519_ix =
        load_instruction_at_checked(usize::from(current_index - 1), instructions_sysvar)
            .map_err(|_| error!(IntentError::InvalidEd25519Instruction))?;

    require_keys_eq!(
        ed25519_ix.program_id,
        ed25519_program::ID,
        IntentError::InvalidEd25519Instruction
    );
    require!(
        ed25519_ix.accounts.is_empty(),
        IntentError::InvalidEd25519Instruction
    );

    let data = ed25519_ix.data.as_slice();
    // Header is 16 bytes for 1 signature.
    require!(data.len() >= 16, IntentError::InvalidEd25519Instruction);
    require_eq!(data[0], 1u8, IntentError::InvalidEd25519Instruction);
    require_eq!(data[1], 0u8, IntentError::InvalidEd25519Instruction);

    let sig_offset = usize::from(read_u16_le(data, 2)?);
    let sig_ix_idx = read_u16_le(data, 4)?;
    let pubkey_offset = usize::from(read_u16_le(data, 6)?);
    let pubkey_ix_idx = read_u16_le(data, 8)?;
    let msg_offset = usize::from(read_u16_le(data, 10)?);
    let msg_size = usize::from(read_u16_le(data, 12)?);
    let msg_ix_idx = read_u16_le(data, 14)?;

    // Require all slices to be inline within the Ed25519 instruction itself.
    require_eq!(sig_ix_idx, u16::MAX, IntentError::InvalidEd25519Instruction);
    require_eq!(
        pubkey_ix_idx,
        u16::MAX,
        IntentError::InvalidEd25519Instruction
    );
    require_eq!(msg_ix_idx, u16::MAX, IntentError::InvalidEd25519Instruction);
    require_eq!(
        msg_size,
        ATTESTATION_MESSAGE_LEN,
        IntentError::AttestationPayloadMismatch
    );

    let sig_end = sig_offset
        .checked_add(64)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    let pubkey_end = pubkey_offset
        .checked_add(32)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    let msg_end = msg_offset
        .checked_add(msg_size)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;

    require!(
        sig_end <= data.len() && pubkey_end <= data.len() && msg_end <= data.len(),
        IntentError::InvalidEd25519Instruction
    );

    let signer_bytes: [u8; 32] = data[pubkey_offset..pubkey_end]
        .try_into()
        .map_err(|_| error!(IntentError::InvalidEd25519Instruction))?;
    let signer_pubkey = Pubkey::new_from_array(signer_bytes);
    require_keys_eq!(
        signer_pubkey,
        *expected_attester,
        IntentError::InvalidAttester
    );

    require!(
        &data[msg_offset..msg_end] == expected_message.as_slice(),
        IntentError::AttestationPayloadMismatch
    );

    Ok(())
}

fn read_u16_le(data: &[u8], offset: usize) -> Result<u16> {
    let end = offset
        .checked_add(2)
        .ok_or_else(|| error!(IntentError::MathOverflow))?;
    let slice: [u8; 2] = data
        .get(offset..end)
        .ok_or_else(|| error!(IntentError::InvalidEd25519Instruction))?
        .try_into()
        .map_err(|_| error!(IntentError::InvalidEd25519Instruction))?;
    Ok(u16::from_le_bytes(slice))
}

#[cfg(test)]
mod tests {
    use super::serialize_attestation_message;
    use crate::state::MarketAttestationV1;
    use anchor_lang::prelude::Pubkey;

    #[test]
    fn attestation_v1_message_layout_matches_spec() {
        let program_id = Pubkey::new_from_array([1u8; 32]);
        let intent = Pubkey::new_from_array([2u8; 32]);
        let asset_id_hash = [3u8; 32];
        let attestation = MarketAttestationV1 {
            price_e8: 0x0102_0304_0506_0708,
            pool_liquidity_usd_e2: 0x1112_1314_1516_1718,
            top10_holder_bps: 0x2122,
            security_flags: 0x31,
            timestamp: 0x4142_4344_4546_4748,
            sequence: 0x5152_5354_5556_5758,
            source_updated_at: 0x6162_6364_6566_6768,
        };
        let msg = serialize_attestation_message(&program_id, &intent, &asset_id_hash, &attestation);

        // Expected bytes written out field by field from the V1 spec (157 bytes).
        let mut expected: Vec<u8> = Vec::new();
        expected.extend_from_slice(b"BASEMENT_INTENT_V1");
        expected.extend_from_slice(&[1u8; 32]);
        expected.extend_from_slice(&[2u8; 32]);
        expected.extend_from_slice(&[3u8; 32]);
        expected.extend_from_slice(&[0x08, 0x07, 0x06, 0x05, 0x04, 0x03, 0x02, 0x01]);
        expected.extend_from_slice(&[0x18, 0x17, 0x16, 0x15, 0x14, 0x13, 0x12, 0x11]);
        expected.extend_from_slice(&[0x22, 0x21]);
        expected.push(0x31);
        expected.extend_from_slice(&[0x48, 0x47, 0x46, 0x45, 0x44, 0x43, 0x42, 0x41]);
        expected.extend_from_slice(&[0x58, 0x57, 0x56, 0x55, 0x54, 0x53, 0x52, 0x51]);
        expected.extend_from_slice(&[0x68, 0x67, 0x66, 0x65, 0x64, 0x63, 0x62, 0x61]);
        assert_eq!(expected.len(), 157);
        assert_eq!(msg.as_slice(), expected.as_slice());
        // sequence at offset 141, source_updated_at at offset 149 (the last 8 bytes).
        assert_eq!(&msg[141..149], &0x5152_5354_5556_5758u64.to_le_bytes());
        assert_eq!(&msg[149..157], &0x6162_6364_6566_6768i64.to_le_bytes());
    }
}
