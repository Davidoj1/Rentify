const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';

function getConfig() {
  return {
    apiKey: process.env.BREVO_API_KEY || '',
    from: {
      email: process.env.BREVO_SENDER_EMAIL || '',
      name: process.env.BREVO_SENDER_NAME || 'Rentify'
    }
  };
}

export function getEmailMode() {
  const { apiKey, from } = getConfig();

  return {
    provider: 'Brevo',
    configured: Boolean(apiKey && from.email),
    from: `${from.name} <${from.email}>`
  };
}

function safeString(
  value,
  fallback = ''
) {
  return String(
    value ?? fallback
  ).trim();
}

function escapeHtml(value) {
  return safeString(value)
    .replaceAll(
      '&',
      '&amp;'
    )
    .replaceAll(
      '<',
      '&lt;'
    )
    .replaceAll(
      '>',
      '&gt;'
    )
    .replaceAll(
      '"',
      '&quot;'
    )
    .replaceAll(
      "'",
      '&#039;'
    );
}

function layout({
  title,
  preheader = '',
  body
}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
</head>

<body style="margin:0;background:#f8fafc;color:#0f172a;font-family:Arial,Helvetica,sans-serif;line-height:1.6">

<div style="display:none;max-height:0;overflow:hidden;opacity:0">
${escapeHtml(preheader)}
</div>

<table
  role="presentation"
  width="100%"
  cellspacing="0"
  cellpadding="0"
  style="background:#f8fafc;padding:32px 16px"
>
<tr>
<td align="center">

<table
  role="presentation"
  width="100%"
  cellspacing="0"
  cellpadding="0"
  style="max-width:620px;background:#ffffff;border:1px solid #e2e8f0;border-radius:18px;overflow:hidden"
>

<tr>
<td
  style="background:#0f766e;padding:24px 28px;color:#ffffff"
>
<div style="font-size:22px;font-weight:800">
Rentify
</div>

<div style="font-size:13px;opacity:.9;margin-top:3px">
Nigeria's rental marketplace
</div>
</td>
</tr>

<tr>
<td style="padding:30px 28px">
${body}
</td>
</tr>

<tr>
<td
  style="padding:20px 28px;border-top:1px solid #e2e8f0;color:#64748b;font-size:12px"
>
Rentify.ng · Lagos, Nigeria<br>
Questions? Contact support@rentify.ng
</td>
</tr>

</table>

</td>
</tr>
</table>

</body>
</html>`;
}

export async function sendEmail({
  to,
  subject,
  html,
  idempotencyKey
}) {
  const { apiKey, from } = getConfig();

  if (!apiKey || !from.email) {
    console.warn(
      `Email skipped: Brevo configuration is missing. Subject: ${subject}`
    );

    return {
      skipped: true,
      reason: 'not_configured'
    };
  }

  const recipients = Array.isArray(to) ? to : [to];

  const validRecipients = recipients
    .map(value => safeString(value))
    .filter(Boolean);

  if (!validRecipients.length) {
    throw new Error('Email recipient is missing.');
  }

  const response = await fetch(BREVO_API_URL, {
    method: 'POST',

    headers: {
      'api-key': apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },

    body: JSON.stringify({
      sender: {
        name: from.name,
        email: from.email
      },

      to: validRecipients.map(email => ({ email })),

      subject: safeString(subject),

      htmlContent: html
    })
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message =
      data?.message ||
      data?.code ||
      'Brevo could not send the email.';

    throw new Error(message);
  }

  return {
    skipped: false,
    id: data?.messageId || null
  };
}

export async function sendWelcomeEmail({
  email,
  name
}) {
  const safeName =
    escapeHtml(
      name || 'there'
    );

  return sendEmail({
    to: email,

    subject:
      'Welcome to Rentify',

    idempotencyKey:
      `welcome:${safeString(email).toLowerCase()}`,

    html: layout({
      title:
        'Welcome to Rentify',

      preheader:
        'Your Rentify account is ready.',

      body: `
        <h1 style="margin:0 0 12px;font-size:28px">
          Welcome to Rentify, ${safeName}.
        </h1>

        <p>
          Your Rentify account has been created successfully.
        </p>

        <p>
          You can use one account to discover rentals,
          make bookings, and—when you are ready—start
          hosting your own listings.
        </p>

        <p style="margin-bottom:0">
          Thanks for joining the Rentify private beta.
        </p>
      `
    })
  });
}

export async function sendPaymentConfirmationEmail({
  email,
  name,
  bookingReference,
  listingTitle,
  startDate,
  endDate,
  total
}) {
  return sendEmail({
    to: email,

    subject:
      `Payment received — ${bookingReference}`,

    idempotencyKey:
      `payment-confirmed:${bookingReference}`,

    html: layout({
      title:
        'Payment received',

      preheader:
        `Your Rentify payment for ${listingTitle || 'your rental'} was verified.`,

      body: `
        <h1 style="margin:0 0 12px;font-size:28px">
          Payment received
        </h1>

        <p>
          Hello ${escapeHtml(name || 'there')},
          your Paystack payment has been successfully verified.
        </p>

        <div
          style="background:#f1f5f9;border-radius:14px;padding:18px;margin:20px 0"
        >
          <strong>
            ${escapeHtml(
              listingTitle ||
              'Rental booking'
            )}
          </strong>
          <br>

          ${escapeHtml(startDate)}
          →
          ${escapeHtml(endDate)}
          <br>

          Reference:
          ${escapeHtml(bookingReference)}
          <br>

          Total:
          ${escapeHtml(total)}
        </div>

        <p>
          Your booking is now recorded in your Rentify account.
          The owner can continue the booking process from
          their Hosting dashboard.
        </p>
      `
    })
  });
}

export async function sendOwnerNewBookingEmail({
  email,
  name,
  bookingReference,
  listingTitle,
  renterName,
  startDate,
  endDate,
  total
}) {
  return sendEmail({
    to: email,

    subject:
      `New paid booking — ${listingTitle || 'your listing'}`,

    idempotencyKey:
      `owner-new-booking:${bookingReference}`,

    html: layout({
      title:
        'New paid booking',

      preheader:
        `A renter has paid for ${listingTitle || 'your listing'}.`,

      body: `
        <h1 style="margin:0 0 12px;font-size:28px">
          You have a new paid booking
        </h1>

        <p>
          Hello ${escapeHtml(name || 'there')},
          a renter has successfully paid for your listing.
        </p>

        <div
          style="background:#f1f5f9;border-radius:14px;padding:18px;margin:20px 0"
        >
          <strong>
            ${escapeHtml(
              listingTitle ||
              'Rental booking'
            )}
          </strong>
          <br>

          Renter:
          ${escapeHtml(
            renterName ||
            'Rentify renter'
          )}
          <br>

          ${escapeHtml(startDate)}
          →
          ${escapeHtml(endDate)}
          <br>

          Reference:
          ${escapeHtml(bookingReference)}
          <br>

          Total paid:
          ${escapeHtml(total)}
        </div>

        <p>
          Sign in to Rentify to review and manage the booking.
        </p>
      `
    })
  });
}

export async function sendBookingStatusEmail({
  email,
  name,
  bookingReference,
  listingTitle,
  status,
  startDate,
  endDate
}) {
  const labels = {
    confirmed:
      'Booking confirmed',

    cancelled:
      'Booking cancelled',

    completed:
      'Booking completed'
  };

  const subject =
    `${labels[status] || 'Booking update'} — ${bookingReference}`;

  return sendEmail({
    to: email,

    subject,

    idempotencyKey:
      `booking-status:${status}:${bookingReference}`,

    html: layout({
      title:
        subject,

      preheader:
        `${labels[status] || 'Your booking has been updated'}.`,

      body: `
        <h1 style="margin:0 0 12px;font-size:28px">
          ${escapeHtml(
            labels[status] ||
            'Booking update'
          )}
        </h1>

        <p>
          Hello ${escapeHtml(name || 'there')},
          your Rentify booking has been updated.
        </p>

        <div
          style="background:#f1f5f9;border-radius:14px;padding:18px;margin:20px 0"
        >
          <strong>
            ${escapeHtml(
              listingTitle ||
              'Rental booking'
            )}
          </strong>
          <br>

          ${escapeHtml(startDate)}
          →
          ${escapeHtml(endDate)}
          <br>

          Reference:
          ${escapeHtml(bookingReference)}
          <br>

          Status:
          ${escapeHtml(status)}
        </div>

        <p>
          Sign in to your Rentify account for the latest
          booking details.
        </p>
      `
    })
  });
}

export async function sendOwnerBookingRequestEmail({
  email,
  name,
  bookingReference,
  listingTitle,
  renterName,
  startDate,
  endDate,
  total,
  responseDeadline,
  bookingUrl
}) {
  return sendEmail({
    to: email,

    subject: `Booking request — ${listingTitle || 'your listing'}`,

    idempotencyKey: `owner-booking-request:${bookingReference}`,

    html: layout({
      title: 'New booking request',

      preheader: `A renter wants to book ${listingTitle || 'your listing'}. Your approval is required.`,

      body: `
        <h1 style="margin:0 0 12px;font-size:28px">
          You have a new booking request
        </h1>

        <p>
          Hello ${escapeHtml(name || 'there')},
          someone wants to book your listing.
          Please review the request and accept or decline it.
        </p>

        <div style="background:#f1f5f9;border-radius:14px;padding:18px;margin:20px 0">
          <strong>${escapeHtml(listingTitle || 'Rental booking')}</strong>
          <br>

          Renter:
          ${escapeHtml(renterName || 'Rentify renter')}
          <br>

          Requested dates:
          ${escapeHtml(startDate)}
          →
          ${escapeHtml(endDate)}
          <br>

          Booking reference:
          ${escapeHtml(bookingReference)}
          <br>

          Rental subtotal:
          ${escapeHtml(total)}
          <br>

          ${
            responseDeadline
              ? `Please respond by: ${escapeHtml(responseDeadline)}`
              : ''
          }
        </div>

        <p>
          <strong>Important:</strong> The renter has not paid.
          Payment will only become available after you approve
          this request.
        </p>

        ${
          bookingUrl
            ? `
              <p style="margin:24px 0">
                <a
                  href="${escapeHtml(bookingUrl)}"
                  style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;padding:14px 22px;border-radius:8px;font-weight:bold"
                >
                  Review booking request
                </a>
              </p>
            `
            : `
              <p>
                Sign in to Rentify and open your Hosting dashboard
                to respond.
              </p>
            `
        }
      `
    })
  });
}

export async function sendRenterBookingApprovalEmail({
  email,
  name,
  bookingReference,
  listingTitle,
  startDate,
  endDate,
  total,
  paymentDeadline
}) {
  return sendEmail({
    to: email,

    subject: `Booking approved — ${bookingReference}`,

    idempotencyKey: `booking-approved:${bookingReference}`,

    html: layout({
      title: 'Your booking has been approved',

      preheader: `The owner accepted your request for ${listingTitle || 'your rental'}.`,

      body: `
        <h1 style="margin:0 0 12px;font-size:28px">
          Your booking request was approved!
        </h1>

        <p>
          Hello ${escapeHtml(name || 'there')},
          good news! The owner has accepted your booking request.
        </p>

        <div style="background:#f1f5f9;border-radius:14px;padding:18px;margin:20px 0">
          <strong>${escapeHtml(listingTitle || 'Rental booking')}</strong>
          <br>

          Dates:
          ${escapeHtml(startDate)}
          →
          ${escapeHtml(endDate)}
          <br>

          Booking reference:
          ${escapeHtml(bookingReference)}
          <br>

          Rental subtotal:
          ${escapeHtml(total)}
          ${
            paymentDeadline
              ? `<br>Payment deadline: ${escapeHtml(paymentDeadline)}`
              : ''
          }
        </div>

        <p>
          You can now sign in to Rentify, open your booking
          and proceed with payment.
        </p>

        <p>
          <strong>Please note:</strong> Approval does not mean
          payment has been completed. Your dates are held
          temporarily while you complete payment.
        </p>
      `
    })
  });
}

export async function sendRenterBookingDeclinedEmail({
  email,
  name,
  bookingReference,
  listingTitle,
  startDate,
  endDate,
  declineReason,
  suggestedAvailableDate
}) {
  return sendEmail({
    to: email,

    subject: `Booking request update — ${bookingReference}`,

    idempotencyKey: `booking-declined:${bookingReference}`,

    html: layout({
      title: 'Booking request declined',

      preheader: `The owner could not accept your request for ${listingTitle || 'your rental'}.`,

      body: `
        <h1 style="margin:0 0 12px;font-size:28px">
          Booking request update
        </h1>

        <p>
          Hello ${escapeHtml(name || 'there')},
          unfortunately, the owner could not accept your
          booking request.
        </p>

        <div style="background:#f1f5f9;border-radius:14px;padding:18px;margin:20px 0">
          <strong>${escapeHtml(listingTitle || 'Rental booking')}</strong>
          <br>

          Requested dates:
          ${escapeHtml(startDate)}
          →
          ${escapeHtml(endDate)}
          <br>

          Booking reference:
          ${escapeHtml(bookingReference)}
          ${
            declineReason
              ? `<br><br><strong>Owner's message:</strong><br>${escapeHtml(declineReason)}`
              : ''
          }
          ${
            suggestedAvailableDate
              ? `<br><br><strong>Suggested available date:</strong><br>${escapeHtml(suggestedAvailableDate)}`
              : ''
          }
        </div>

        <p>
          No payment was taken for this declined request.
          You can explore other available listings on Rentify
          or contact the owner about the suggested date.
        </p>
      `
    })
  });
}
