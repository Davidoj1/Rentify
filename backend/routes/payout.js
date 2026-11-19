
import express from 'express';
import User from '../models/User.js';
import { auth } from '../middleware/auth.js';

import {
  listNigerianBanks,
  resolveBankAccount,
  createLandlordSubaccount,
  updateLandlordSubaccount
} from '../utils/paystack.js';

const router = express.Router();

function isOwner(user) {
  const roles = Array.isArray(user.roles) ? user.roles : [];

  return (
    user.role === 'owner' ||
    user.role === 'admin' ||
    roles.includes('owner') ||
    roles.includes('admin')
  );
}

function maskAccountNumber(accountNumber) {
  return `******${String(accountNumber).slice(-4)}`;
}

function normalizeName(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
}

/*
 * Return payout information only to the authenticated account owner.
 * Never expose the full account number or Paystack subaccount code.
 */
function safePayout(user) {
  const payout = user?.payout;

  return {
    provider: payout?.provider || 'Paystack',
    accountName: payout?.accountName || '',
    bankName: payout?.bankName || '',
    maskedAccountNumber: payout?.maskedAccountNumber || '',
    verified: payout?.verified === true,
    verifiedAt: payout?.verifiedAt || null
  };
}

/*
 * GET /api/payout/banks
 * Retrieve active Nigerian banks.
 */
router.get('/banks', auth, async (_req, res) => {
  try {
    const banks = await listNigerianBanks();

    return res.json({
      banks: banks
        .filter(bank => bank.active !== false)
        .map(bank => ({
          name: bank.name,
          code: String(bank.code),
          id: bank.id
        }))
    });
  } catch (error) {
    console.error('Payout bank list error:', error.message);

    return res.status(502).json({
      message: 'Could not load Nigerian banks.'
    });
  }
});

/*
 * GET /api/payout
 * Retrieve the authenticated user's payout status.
 */
router.get('/', auth, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);

    if (!user) {
      return res.status(404).json({
        message: 'User account not found.'
      });
    }

    return res.json({
      payout: safePayout(user)
    });
  } catch (error) {
    console.error('Get payout details error:', error.message);

    return res.status(500).json({
      message: 'Could not load payout details.'
    });
  }
});

/*
 * POST /api/payout/resolve
 * Verify bank account details before registration.
 */
router.post('/resolve', auth, async (req, res) => {
  try {
    const accountNumber = String(
      req.body?.accountNumber || ''
    ).trim();

    const bankCode = String(
      req.body?.bankCode || ''
    ).trim();

    const resolved = await resolveBankAccount({
      accountNumber,
      bankCode
    });

    if (!resolved?.account_name) {
      return res.status(400).json({
        message: 'Paystack could not verify this bank account.'
      });
    }

    return res.json({
      accountName: resolved.account_name
    });
  } catch (error) {
    return res.status(400).json({
      message: error.message || 'Could not verify this bank account.'
    });
  }
});

/*
 * POST /api/payout
 * Register or update the landlord's Paystack subaccount.
 */
router.post('/', auth, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);

    if (!user) {
      return res.status(404).json({
        message: 'User account not found.'
      });
    }

    if (!isOwner(user)) {
      return res.status(403).json({
        message: 'Enable Hosting before setting up landlord payouts.'
      });
    }

    const businessName = String(
      req.body?.businessName || user.name || ''
    ).trim();

    const bankCode = String(
      req.body?.bankCode || ''
    ).trim();

    const accountNumber = String(
      req.body?.accountNumber || ''
    ).trim();

    const confirmedAccountName = normalizeName(
      req.body?.confirmedAccountName
    );

    if (
      !businessName ||
      !/^\d+$/.test(bankCode) ||
      !/^\d{10}$/.test(accountNumber)
    ) {
      return res.status(400).json({
        message: 'Business name, bank, and a valid 10-digit account number are required.'
      });
    }

    /*
     * Get the official bank name from Paystack.
     * Do not trust the bank name supplied by the frontend.
     */
    const banks = await listNigerianBanks();

    const selectedBank = banks.find(
      bank => String(bank.code) === bankCode && bank.active !== false
    );

    if (!selectedBank) {
      return res.status(400).json({
        message: 'Please select a valid active Nigerian bank.'
      });
    }

    /*
     * Resolve the account again on the server.
     */
    const resolved = await resolveBankAccount({
      accountNumber,
      bankCode
    });

    if (!resolved?.account_name) {
      return res.status(400).json({
        message: 'Paystack could not verify this bank account.'
      });
    }

    if (
      !confirmedAccountName ||
      confirmedAccountName !== normalizeName(resolved.account_name)
    ) {
      return res.status(400).json({
        message: 'The account name confirmation does not match the name returned by the bank.',
        accountName: resolved.account_name
      });
    }

    const contactName = user.name;
    const contactEmail = user.email;
    const contactPhone = user.phone;

    const existingCode = user.payout?.subaccountCode;

    const subaccount = existingCode
      ? await updateLandlordSubaccount({
          subaccountCode: existingCode,
          businessName,
          bankCode,
          accountNumber,
          email: contactEmail,
          contactName,
          phone: contactPhone
        })
      : await createLandlordSubaccount({
          businessName,
          bankCode,
          accountNumber,
          email: contactEmail,
          contactName,
          phone: contactPhone
        });

    if (!subaccount?.subaccount_code) {
      return res.status(502).json({
        message: 'Paystack did not confirm the landlord payout account.'
      });
    }

    /*
     * Save payout details only after Paystack succeeds.
     * The complete account number is never stored.
     */
    user.payout = {
      provider: 'Paystack',
      accountName: resolved.account_name,
      bankName: selectedBank.name,
      bankCode,
      maskedAccountNumber: maskAccountNumber(accountNumber),
      subaccountCode: subaccount.subaccount_code,
      verified: true,
      verifiedAt: new Date()
    };

    await user.save();

    return res.json({
      message: 'Your landlord payout account has been verified and connected.',
      payout: safePayout(user)
    });
  } catch (error) {
    console.error('Save payout details error:', error.message);

    return res.status(502).json({
      message: error.message || 'Could not save payout details.'
    });
  }
});

export default router;
