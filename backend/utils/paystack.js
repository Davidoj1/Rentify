const PAYSTACK_BASE = 'https://api.paystack.co';

/*
 * Rentify's platform commission is configured once through
 * PLATFORM_FEE_RATE in backend/.env.
 *
 * The value is a decimal rate:
 *   0.05 = Rentify 5%, owner 95%
 *
 * Keep this helper as the single source of truth for both booking
 * calculations and Paystack subaccount percentage_charge.
 */
export function getPlatformFeeRate() {
  const configuredRate = process.env.PLATFORM_FEE_RATE;
  const feeRate =
    configuredRate === undefined || configuredRate === ''
      ? 0.05
      : Number(configuredRate);

  if (
    !Number.isFinite(feeRate) ||
    feeRate < 0 ||
    feeRate > 1
  ) {
    throw new Error(
      'PLATFORM_FEE_RATE must be a number between 0 and 1. Use 0.05 for 5%.'
    );
  }

  return feeRate;
}

function getPlatformPercentage() {
  return Number((getPlatformFeeRate() * 100).toFixed(4));
}

function getSecretKey() {
  return process.env.PAYSTACK_SECRET_KEY || '';
}

function requireSecretKey() {
  const secretKey = getSecretKey();

  if (!secretKey || secretKey.includes('your_key_here')) {
    throw new Error(
      'Paystack secret key is missing. Add PAYSTACK_SECRET_KEY to backend/.env.'
    );
  }

  return secretKey;
}

async function paystackRequest(endpoint, { method = 'GET', body } = {}) {
  const secretKey = requireSecretKey();

  const response = await fetch(`${PAYSTACK_BASE}${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/json'
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });

  let data;

  try {
    data = await response.json();
  } catch {
    throw new Error('Paystack returned an invalid response.');
  }

  if (!response.ok || !data?.status) {
    throw new Error(
      data?.message || 'Paystack request could not be completed.'
    );
  }

  return data.data;
}

/*
 * Returns the current Paystack configuration.
 */
export function getPaymentMode() {
  const publicKey = process.env.PAYSTACK_PUBLIC_KEY || '';
  const secretKey = getSecretKey();

  return {
    provider: 'Paystack',
    mode: secretKey.startsWith('sk_live_') ? 'live' : 'test',
    configured:
      publicKey.startsWith('pk_test_') ||
      publicKey.startsWith('pk_live_') ||
      secretKey.startsWith('sk_test_') ||
      secretKey.startsWith('sk_live_'),
    commissionRate: getPlatformFeeRate(),
    publicKey: publicKey || 'missing_public_key'
  };
}

/*
 * Retrieve Nigerian banks from Paystack.
 */
export async function listNigerianBanks() {
  const banks = await paystackRequest(
    '/bank?country=nigeria&perPage=100'
  );

  return Array.isArray(banks) ? banks : [];
}

/*
 * Verify a Nigerian bank account using Paystack.
 */
export async function resolveBankAccount({
  accountNumber,
  bankCode
}) {
  const normalizedAccountNumber = String(accountNumber || '').trim();
  const normalizedBankCode = String(bankCode || '').trim();

  if (!/^\d{10}$/.test(normalizedAccountNumber)) {
    throw new Error(
      'Enter a valid 10-digit Nigerian bank account number.'
    );
  }

  if (!/^\d+$/.test(normalizedBankCode)) {
    throw new Error('Select a valid bank.');
  }

  const query = new URLSearchParams({
    account_number: normalizedAccountNumber,
    bank_code: normalizedBankCode
  });

  return paystackRequest(`/bank/resolve?${query.toString()}`);
}

/*
 * Create a landlord Paystack subaccount.
 *
 * Rentify receives the configured platform percentage.
 * The landlord receives the remaining percentage.
 *
 * The bank account is resolved before creating the subaccount.
 */
export async function createLandlordSubaccount({
  businessName,
  bankCode,
  accountNumber,
  email,
  contactName,
  phone
}) {
  const normalizedBusinessName = String(businessName || '').trim();
  const normalizedAccountNumber = String(accountNumber || '').trim();
  const normalizedBankCode = String(bankCode || '').trim();

  if (!normalizedBusinessName) {
    throw new Error(
      'A landlord or business name is required.'
    );
  }

  const resolvedAccount = await resolveBankAccount({
    accountNumber: normalizedAccountNumber,
    bankCode: normalizedBankCode
  });

  if (!resolvedAccount?.account_name) {
    throw new Error(
      'Paystack could not verify this bank account.'
    );
  }

  const payload = {
    business_name: normalizedBusinessName,
    bank_code: normalizedBankCode,
    account_number: normalizedAccountNumber,
    percentage_charge: getPlatformPercentage()
  };

  if (email) {
    payload.primary_contact_email = email;
  }

  if (contactName) {
    payload.primary_contact_name = contactName;
  }

  if (phone) {
    payload.primary_contact_phone = phone;
  }

  const subaccount = await paystackRequest('/subaccount', {
    method: 'POST',
    body: payload
  });

  if (!subaccount?.subaccount_code) {
    throw new Error(
      'Paystack did not return a subaccount code.'
    );
  }

  return {
    ...subaccount,
    resolved_account_name: resolvedAccount.account_name
  };
}

/*
 * Update an existing landlord Paystack subaccount.
 *
 * The new bank account is resolved before updating.
 * Existing active/inactive status is not forcibly changed.
 */
export async function updateLandlordSubaccount({
  subaccountCode,
  businessName,
  bankCode,
  accountNumber,
  email,
  contactName,
  phone
}) {
  const normalizedCode = String(subaccountCode || '').trim();

  if (!/^ACCT_[A-Za-z0-9]+$/.test(normalizedCode)) {
    throw new Error(
      'The landlord Paystack subaccount is invalid.'
    );
  }

  const normalizedBusinessName = String(businessName || '').trim();
  const normalizedAccountNumber = String(accountNumber || '').trim();
  const normalizedBankCode = String(bankCode || '').trim();

  if (!normalizedBusinessName) {
    throw new Error(
      'A landlord or business name is required.'
    );
  }

  const resolvedAccount = await resolveBankAccount({
    accountNumber: normalizedAccountNumber,
    bankCode: normalizedBankCode
  });

  if (!resolvedAccount?.account_name) {
    throw new Error(
      'Paystack could not verify this bank account.'
    );
  }

  const payload = {
    business_name: normalizedBusinessName,
    bank_code: normalizedBankCode,
    account_number: normalizedAccountNumber,
    percentage_charge: getPlatformPercentage()
  };

  if (email) {
    payload.primary_contact_email = email;
  }

  if (contactName) {
    payload.primary_contact_name = contactName;
  }

  if (phone) {
    payload.primary_contact_phone = phone;
  }

  const subaccount = await paystackRequest(
    `/subaccount/${encodeURIComponent(normalizedCode)}`,
    {
      method: 'PUT',
      body: payload
    }
  );

  if (!subaccount?.subaccount_code) {
    throw new Error(
      'Paystack did not confirm the subaccount update.'
    );
  }

  return {
    ...subaccount,
    resolved_account_name: resolvedAccount.account_name
  };
}

/*
 * Update only the commission percentage on an existing subaccount.
 *
 * This is intended for a controlled one-time migration when Rentify's
 * commission changes. It does not request or modify bank account details.
 */
export async function updateLandlordSubaccountCommission(subaccountCode) {
  const normalizedCode = String(subaccountCode || '').trim();

  if (!/^ACCT_[A-Za-z0-9]+$/.test(normalizedCode)) {
    throw new Error(
      'The landlord Paystack subaccount is invalid.'
    );
  }

  const subaccount = await paystackRequest(
    `/subaccount/${encodeURIComponent(normalizedCode)}`,
    {
      method: 'PUT',
      body: {
        percentage_charge: getPlatformPercentage()
      }
    }
  );

  if (!subaccount?.subaccount_code) {
    throw new Error(
      'Paystack did not confirm the subaccount commission update.'
    );
  }

  return subaccount;
}

/*
 * Initialize a Paystack transaction.
 *
 * When subaccountCode is supplied:
 * - Rentify receives its configured commission percentage.
 * - The landlord receives the remaining percentage.
 * - Rentify's main account bears Paystack processing fees
 *   through bearer: 'account'.
 */
export async function initializePayment({
  email,
  amount,
  reference,
  metadata,
  subaccountCode,
  bearer = 'account'
}) {
  const secretKey = requireSecretKey();

  if (!['account', 'subaccount'].includes(bearer)) {
    throw new Error(
      'Invalid Paystack transaction fee bearer.'
    );
  }

  if (
    !email ||
    !Number.isFinite(Number(amount)) ||
    Number(amount) <= 0 ||
    !reference
  ) {
    throw new Error(
      'Invalid payment initialization details.'
    );
  }

  const callbackUrl = `${
    process.env.FRONTEND_URL || 'http://localhost:5173'
  }/#/payment/verify?reference=${encodeURIComponent(reference)}`;

  const payload = {
    email,
    amount: Math.round(Number(amount) * 100),
    reference,
    callback_url: callbackUrl,
    metadata
  };

  if (subaccountCode) {
    if (!/^ACCT_[A-Za-z0-9]+$/.test(String(subaccountCode))) {
      throw new Error(
        'The landlord Paystack subaccount is invalid.'
      );
    }

    payload.subaccount = subaccountCode;
    payload.bearer = bearer;
  }

  const response = await fetch(
    `${PAYSTACK_BASE}/transaction/initialize`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    }
  );

  let data;

  try {
    data = await response.json();
  } catch {
    throw new Error(
      'Paystack returned an invalid payment initialization response.'
    );
  }

  if (!response.ok || !data?.status) {
    throw new Error(
      data?.message || 'Could not initialize Paystack payment.'
    );
  }

  return data.data;
}

/*
 * Verify a Paystack transaction.
 */
export async function verifyPayment(reference) {
  const secretKey = requireSecretKey();

  const response = await fetch(
    `${PAYSTACK_BASE}/transaction/verify/${encodeURIComponent(reference)}`,
    {
      headers: {
        Authorization: `Bearer ${secretKey}`
      }
    }
  );

  let data;

  try {
    data = await response.json();
  } catch {
    throw new Error(
      'Paystack returned an invalid payment verification response.'
    );
  }

  if (!response.ok || !data?.status) {
    throw new Error(
      data?.message || 'Could not verify payment with Paystack.'
    );
  }

  return data.data;
}