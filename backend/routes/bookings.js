import express from 'express';
import mongoose from 'mongoose';

import Booking from '../models/Booking.js';
import Listing from '../models/Listing.js';
import Message from '../models/Message.js';
import User from '../models/User.js';
import { auth } from '../middleware/auth.js';
import { cleanBooking } from '../utils/format.js';

import {
  getPaymentMode,
  getPlatformFeeRate,
  initializePayment,
  verifyPayment
} from '../utils/paystack.js';

import {
  sendPaymentConfirmationEmail,
  sendOwnerNewBookingEmail,
  sendBookingStatusEmail,
  sendOwnerBookingRequestEmail,
  sendRenterBookingApprovalEmail,
  sendRenterBookingDeclinedEmail
} from '../utils/email.js';

const router = express.Router();

const MAX_BOOKING_DAYS = 365;
const MAX_DATE_YEARS_AHEAD = 2;
const PAYMENT_HOLD_MINUTES = 15;

async function sendEmailSafely(label, send) {
  try {
    await send();
  } catch (error) {
    console.error(`${label} error:`, error);
  }
}

const nights = (a, b) =>
  Math.max(
    1,
    Math.ceil(
      (
        new Date(`${b}T00:00:00Z`) -
        new Date(`${a}T00:00:00Z`)
      ) /
        (1000 * 60 * 60 * 24)
    )
  );

const overlaps = (
  startA,
  endA,
  startB,
  endB
) =>
  startA < endB &&
  endA > startB;


function hasAvailabilityBlockOverlap(
  listing,
  startDate,
  endDate
) {
  return (listing?.availabilityBlocks || []).some(
    block =>
      overlaps(
        startDate,
        endDate,
        block.startDate,
        block.endDate
      )
  );
}


function isValidObjectId(value) {
  return /^[a-f\d]{24}$/i.test(
    String(value || '')
  );
}

function isValidDateOnly(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    return false;
  }

  const date = new Date(
    `${value}T00:00:00Z`
  );

  return (
    !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
  );
}

function startOfTodayUtc() {
  const now = new Date();

  return new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate()
    )
  );
}

function maxAllowedStartDateUtc() {
  const today = startOfTodayUtc();

  return new Date(
    Date.UTC(
      today.getUTCFullYear() +
        MAX_DATE_YEARS_AHEAD,
      today.getUTCMonth(),
      today.getUTCDate()
    )
  );
}

function isValidReference(reference) {
  return (
    typeof reference === 'string' &&
    reference.length >= 8 &&
    reference.length <= 100 &&
    /^[A-Za-z0-9._:-]+$/.test(reference)
  );
}

function toNumber(value) {
  const number =
    typeof value === 'number'
      ? value
      : Number(value);

  return Number.isFinite(number)
    ? number
    : null;
}

/*
|--------------------------------------------------------------------------
| Automatically complete expired rental bookings
|--------------------------------------------------------------------------
*/
async function completeExpiredBookings() {
  const today =
    startOfTodayUtc()
      .toISOString()
      .slice(0, 10);

  await Booking.updateMany(
    {
      endDate: {
        $lt: today
      },

      status: {
        $in: [
          'paid',
          'confirmed'
        ]
      }
    },
    {
      $set: {
        status: 'completed'
      }
    }
  );
}

/*
|--------------------------------------------------------------------------
| Automatically release expired payment holds
|--------------------------------------------------------------------------
|
| Pending bookings reserve dates for 15 minutes.
|
| Older pending bookings without expiresAt are
| expired using their createdAt timestamp.
|
| This function expires payment-awaiting records only.
| It does not change failed records into another status.
|--------------------------------------------------------------------------
*/
async function expirePendingBookings() {
  const now = new Date();

  const legacyCutoff = new Date(
    now.getTime() -
      PAYMENT_HOLD_MINUTES * 60 * 1000
  );

  await Booking.updateMany(
    {
      status: 'pending_payment',
      $or: [
        { expiresAt: { $lte: now } },
        {
          expiresAt: { $exists: false },
          createdAt: { $lte: legacyCutoff }
        }
      ]
    },
    {
      $set: {
        status: 'failed'
      }
    }
  );

    await Booking.updateMany(
    {
      status: {
        $in: [
          'approved_awaiting_payment',
          'instant_awaiting_payment'
        ]
      },
      expiresAt: { $lte: now }
    },
    {
      $set: {
        status: 'expired'
      }
    }
  );
}

/*
|--------------------------------------------------------------------------
| Automatically expire unanswered owner approval requests
|--------------------------------------------------------------------------
*/
async function expireOwnerApprovalRequests() {
  const now = new Date();

  await Booking.updateMany(
    {
      status: 'pending_owner_approval',
      ownerResponseExpiresAt: { $lte: now }
    },
    {
      $set: {
        status: 'expired'
      }
    }
  );
}

/*
|--------------------------------------------------------------------------
| Determine whether a booking's payment hold expired
|--------------------------------------------------------------------------
|
| This checks the actual expiry time.
| It does not treat every failed booking as expired.
|--------------------------------------------------------------------------
*/
function isPaymentHoldExpired(booking) {
  const now = new Date();

  if (booking.expiresAt) {
    return new Date(booking.expiresAt) <= now;
  }

  if (booking.createdAt) {
    const legacyExpiry = new Date(
      new Date(booking.createdAt).getTime() +
        PAYMENT_HOLD_MINUTES * 60 * 1000
    );

    return legacyExpiry <= now;
  }

  return false;
}

/*
|--------------------------------------------------------------------------
| GET /api/bookings
|--------------------------------------------------------------------------
*/
router.get(
  '/',
  auth,
  async (req, res) => {
    try {
      await completeExpiredBookings();
      await expirePendingBookings();
      await expireOwnerApprovalRequests();

      const userId = req.user._id;
      const role = req.user.role;

      let query;

      const isAdmin =
        role === 'admin' ||
        req.userRoles?.includes('admin');

      const isHosting =
        req.user.activeMode === 'hosting';

      if (isAdmin) {
        query = {};
      } else if (isHosting) {
        query = {
          ownerId: userId
        };
      } else {
        query = {
          renterId: userId
        };
      }

      const bookings =
        await Booking.find(query)
          .populate('listingId')
          .populate('renterId')
          .populate('ownerId')
          .sort({
            createdAt: -1
          });

      return res.json({
        bookings:
          bookings.map(
            booking =>
              cleanBooking(
                booking,
                booking.listingId
              )
          )
      });
    } catch (error) {
      console.error(
        'Get bookings error:',
        error
      );

      return res.status(500).json({
        message:
          'Could not load bookings.'
      });
    }
  }
);


/*
|--------------------------------------------------------------------------
| POST /api/bookings
|--------------------------------------------------------------------------
| Creates a booking request. No payment is initialized until owner approval.
|--------------------------------------------------------------------------
*/
router.post(
  '/',
  auth,
  async (req, res) => {
    let session;

    try {
      const {
        listingId,
        startDate,
        endDate
      } = req.body || {};

      if (!isValidObjectId(listingId)) {
        return res.status(400).json({
          message: 'Invalid listing ID.'
        });
      }

      if (
        !isValidDateOnly(startDate) ||
        !isValidDateOnly(endDate)
      ) {
        return res.status(400).json({
          message: 'Dates must use YYYY-MM-DD format.'
        });
      }

      const start = new Date(`${startDate}T00:00:00Z`);
      const end = new Date(`${endDate}T00:00:00Z`);

      if (end <= start) {
        return res.status(400).json({
          message: 'End date must be after start date.'
        });
      }

      if (start < startOfTodayUtc()) {
        return res.status(400).json({
          message: 'Booking start date cannot be in the past.'
        });
      }

      if (start > maxAllowedStartDateUtc()) {
        return res.status(400).json({
          message: `Booking start date cannot be more than ${MAX_DATE_YEARS_AHEAD} years ahead.`
        });
      }

      const days = nights(startDate, endDate);

      if (days > MAX_BOOKING_DAYS) {
        return res.status(400).json({
          message: `Booking duration cannot exceed ${MAX_BOOKING_DAYS} days.`
        });
      }

      let feeRate;

      try {
        feeRate = getPlatformFeeRate();
      } catch (configurationError) {
        console.error(
          'Platform fee configuration error:',
          configurationError
        );

        return res.status(500).json({
          message: 'Platform fee configuration is invalid.'
        });
      }

      await expirePendingBookings();
      await expireOwnerApprovalRequests();

      const activeStatuses = [
        'pending_owner_approval',
        'approved_awaiting_payment',
        'instant_awaiting_payment',
        'pending_payment',
        'paid',
        'confirmed'
      ];

      const reference =
        `RNT-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

      const approvalMinutes = Math.max(
        1,
        Number(process.env.OWNER_APPROVAL_MINUTES || 120)
      );

      const ownerResponseExpiresAt = new Date(
        Date.now() + approvalMinutes * 60 * 1000
      );

      session = await mongoose.startSession();

      let booking = null;
      let listingForResponse = null;
      let transactionResult = null;

      await session.withTransaction(async () => {
        // Reset results in case MongoDB retries the transaction.
        booking = null;
        listingForResponse = null;
        transactionResult = null;

      // Always read the latest listing inside the transaction.
        const listing = await Listing.findById(
          listingId
        ).session(session);

        if (!listing) {
          transactionResult = {
            status: 404,
            message: 'Listing not found.'
          };
          return;
        }

        if (
          String(listing.ownerId) ===
          String(req.user._id)
        ) {
          transactionResult = {
            status: 400,
            message: 'You cannot book your own listing.'
          };
          return;
        }

        if (listing.available === false) {
          transactionResult = {
            status: 400,
            message: 'This listing is currently unavailable.'
          };
          return;
        }

        if (
          listing.status &&
          listing.status !== 'active'
        ) {
          transactionResult = {
            status: 400,
            message: 'This listing is not available for booking.'
          };
          return;
        }

        if (
          hasAvailabilityBlockOverlap(
            listing,
            startDate,
            endDate
          )
        ) {
          transactionResult = {
            status: 409,
            message: 'These dates are unavailable because the owner has blocked them. Please select different dates.'
          };
          return;
        }

        const price = toNumber(listing.price);

        if (price === null || price < 0) {
          transactionResult = {
            status: 500,
            message: 'Listing has an invalid price.'
          };
          return;
        }

        const subtotal =
          Math.round(price * days * 100) / 100;

        const platformFee =
          Math.round(subtotal * feeRate * 100) / 100;

        const landlordEarnings =
          Math.round(
            (subtotal - platformFee) * 100
          ) / 100;

        const total = subtotal;

        // Check active bookings inside the transaction.
        const conflictingBooking = await Booking.findOne({
          listingId: listing._id,
          status: { $in: activeStatuses },
          startDate: { $lt: endDate },
          endDate: { $gt: startDate }
        })
          .select('_id')
          .session(session);

        if (conflictingBooking) {
          transactionResult = {
            status: 409,
            message: 'This listing is already requested or booked for part or all of those dates.'
          };
          return;
        }

        /*
         * Shared listing-level write guard.
         * Owner availability changes also update this document.
         * Concurrent transactions therefore cannot both commit
         * based on outdated availability information.
         */
        const guardedListing = await Listing.findOneAndUpdate(
          {
            _id: listing._id
          },
          {
            $inc: {
              availabilityVersion: 1
            }
          },
          {
            new: true,
            session
          }
        );

        if (!guardedListing) {
          throw new Error(
            'Could not secure listing availability.'
          );
        }

                const bookingMode =
          listing.bookingMode === 'instant'
            ? 'instant'
            : 'request';

        if (bookingMode === 'instant') {
          const ownerAccount = await User.findById(
            listing.ownerId
          ).session(session);

          const subaccountCode =
            ownerAccount?.payout?.verified === true
              ? ownerAccount?.payout?.subaccountCode
              : null;

          if (
            !subaccountCode ||
            !/^ACCT_[A-Za-z0-9]+$/.test(String(subaccountCode))
          ) {
            transactionResult = {
              status: 409,
              message: 'This owner must verify their payout account before accepting instant bookings.'
            };
            return;
          }
        }

        const paymentExpiresAt = new Date(
          Date.now() + PAYMENT_HOLD_MINUTES * 60 * 1000
        );

        const createdBookings = await Booking.create(
          [{
            listingId: listing._id,
            renterId: req.user._id,
            ownerId: listing.ownerId,
            bookingMode,
            startDate,
            endDate,
            days,
            subtotal,
            platformFee,
            landlordEarnings,
            total,
            reference,
            expiresAt:
              bookingMode === 'instant'
                ? paymentExpiresAt
                : ownerResponseExpiresAt,
            ownerResponseExpiresAt:
              bookingMode === 'request'
                ? ownerResponseExpiresAt
                : null,
            status:
              bookingMode === 'instant'
                ? 'instant_awaiting_payment'
                : 'pending_owner_approval'
          }],
          { session }
        );

        booking = createdBookings[0];
        listingForResponse = listing;

        transactionResult = {
          status: 201
        };
      });

      if (transactionResult?.status !== 201) {
        return res.status(
          transactionResult?.status || 500
        ).json({
          message:
            transactionResult?.message ||
            'Could not create booking request.'
        });
      }

      // Send approval notifications only for request bookings.
      if (booking.bookingMode === 'request') {
        const [owner, renter] = await Promise.all([
          User.findById(listingForResponse.ownerId),
          User.findById(req.user._id)
        ]);

        await sendEmailSafely(
          'Owner booking request email',
          () =>
            sendOwnerBookingRequestEmail({
              email: owner?.email,
              name: owner?.name,
              bookingReference: booking.reference,
              bookingUrl: `${(
                process.env.FRONTEND_URL ||
                'http://localhost:5173'
              ).replace(/\/+$/, '')}/#/owner?booking=${encodeURIComponent(
                String(booking._id)
              )}`,
              listingTitle: listingForResponse.title,
              renterName: renter?.name || req.user.name,
              startDate,
              endDate,
              total: `₦${booking.total.toLocaleString('en-NG')}`,
              responseDeadline: ownerResponseExpiresAt.toLocaleString('en-NG')
            })
        );
      }

      return res.status(201).json({
        booking: cleanBooking(
          booking,
          listingForResponse
        ),
        payment: null,
                message:
          booking.bookingMode === 'instant'
            ? 'Your dates are temporarily reserved. Continue to payment within 15 minutes.'
            : 'Your booking request has been sent to the owner. You can pay after it is approved.'
      });
    } catch (error) {
      console.error(
        'Create booking request error:',
        error
      );

      return res.status(500).json({
        message: 'Could not create booking request.'
      });
    } finally {
      if (session) {
        await session.endSession();
      }
    }
  }
);


/*
|--------------------------------------------------------------------------
| PATCH /api/bookings/:id/approve
|--------------------------------------------------------------------------
| Owner approval starts the 15-minute payment hold. It does not take payment.
|--------------------------------------------------------------------------
*/
router.patch('/:id/approve', auth, async (req, res) => {
  try {
    const bookingId = req.params.id;

    if (!isValidObjectId(bookingId)) {
      return res.status(400).json({
        message: 'Invalid booking ID.'
      });
    }

    await expireOwnerApprovalRequests();

    const booking = await Booking.findById(bookingId)
      .populate('listingId');

    if (!booking) {
      return res.status(404).json({
        message: 'Booking not found.'
      });
    }

    const isAdmin =
      req.user.role === 'admin' ||
      req.userRoles?.includes('admin');

    if (
      !isAdmin &&
      String(booking.ownerId) !== String(req.user._id)
    ) {
      return res.status(403).json({
        message: 'You are not allowed to approve this booking.'
      });
    }

    if (booking.status !== 'pending_owner_approval') {
      return res.status(409).json({
        message: `This request is no longer awaiting approval (${booking.status}).`
      });
    }

    if (
      booking.ownerResponseExpiresAt &&
      new Date(booking.ownerResponseExpiresAt) <= new Date()
    ) {
      booking.status = 'expired';
      await booking.save();

      return res.status(410).json({
        message: 'The owner approval window has expired.'
      });
    }

    await expirePendingBookings();

    const owner = await User.findById(booking.ownerId);

    const subaccountCode =
      owner?.payout?.verified === true
        ? owner?.payout?.subaccountCode
        : null;

    if (
      !subaccountCode ||
      !/^ACCT_[A-Za-z0-9]+$/.test(String(subaccountCode))
    ) {
      return res.status(409).json({
        message: 'Complete and verify your Paystack payout setup before approving booking requests.'
      });
    }

    const paymentDeadline = new Date(
      Date.now() + PAYMENT_HOLD_MINUTES * 60 * 1000
    );

    let session;
    let approved = null;
    let approvalOutcome = null;

    try {
      session = await mongoose.startSession();

      await session.withTransaction(async () => {
        // Reset results if MongoDB retries the transaction.
        approved = null;
        approvalOutcome = null;

        // Reload the booking inside the transaction.
        const currentBooking = await Booking.findById(
          booking._id
        ).session(session);

        if (!currentBooking) {
          approvalOutcome = {
            status: 404,
            message: 'Booking not found.'
          };
          return;
        }

        if (currentBooking.status !== 'pending_owner_approval') {
          approvalOutcome = {
            status: 409,
            message: 'This request has already been responded to or is no longer awaiting approval.'
          };
          return;
        }

        const now = new Date();

        if (
          currentBooking.ownerResponseExpiresAt &&
          new Date(currentBooking.ownerResponseExpiresAt) <= now
        ) {
          currentBooking.status = 'expired';
          await currentBooking.save({ session });

          approvalOutcome = {
            status: 410,
            message: 'The owner approval window has expired.'
          };
          return;
        }

        // Reload the listing inside the transaction.
        const listing = await Listing.findById(
          currentBooking.listingId
        ).session(session);

        if (!listing) {
          approvalOutcome = {
            status: 404,
            message: 'The listing for this booking could not be found.'
          };
          return;
        }

        if (
          hasAvailabilityBlockOverlap(
            listing,
            currentBooking.startDate,
            currentBooking.endDate
          )
        ) {
          approvalOutcome = {
            status: 409,
            message: 'These dates have been blocked by the owner and this booking cannot be approved.'
          };
          return;
        }

        const activeStatuses = [
          'pending_owner_approval',
          'approved_awaiting_payment',
          'pending_payment',
          'paid',
          'confirmed'
        ];

        const conflictingBooking = await Booking.findOne({
          _id: { $ne: currentBooking._id },
          listingId: listing._id,
          status: { $in: activeStatuses },
          startDate: { $lt: currentBooking.endDate },
          endDate: { $gt: currentBooking.startDate }
        })
          .select('_id')
          .session(session);

        if (conflictingBooking) {
          approvalOutcome = {
            status: 409,
            message: 'These dates are no longer available. The request cannot be approved.'
          };
          return;
        }

        /*
        * Shared listing-level write guard.
        * Booking creation and availability-block changes
        * also update this Listing document.
        */
        const guardedListing = await Listing.findOneAndUpdate(
          { _id: listing._id },
          {
            $inc: {
              availabilityVersion: 1
            }
          },
          {
            new: true,
            session
          }
        );

        if (!guardedListing) {
          throw new Error(
            'Could not secure listing availability during approval.'
          );
        }

        // Conditionally approve the booking inside the same transaction.
        approved = await Booking.findOneAndUpdate(
          {
            _id: currentBooking._id,
            status: 'pending_owner_approval',
            ...(currentBooking.ownerResponseExpiresAt
              ? {
                  ownerResponseExpiresAt: {
                    $gt: now
                  }
                }
              : {})
          },
          {
            $set: {
              status: 'approved_awaiting_payment',
              ownerRespondedAt: now,
              ownerApprovedAt: now,
              expiresAt: paymentDeadline
            }
          },
          {
            new: true,
            session
          }
        );

        if (!approved) {
          approvalOutcome = {
            status: 409,
            message: 'This request has already been responded to or has expired.'
          };
          return;
        }

        approvalOutcome = {
          status: 200
        };
      });
    } finally {
      if (session) {
        await session.endSession();
      }
    }

    if (!approved) {
      return res.status(
        approvalOutcome?.status || 409
      ).json({
        message:
          approvalOutcome?.message ||
          'Could not approve this booking.'
      });
    }


    const renter = await User.findById(booking.renterId);

    await sendEmailSafely(
      'Renter booking approval email',
      () =>
        sendRenterBookingApprovalEmail({
          email: renter?.email,
          name: renter?.name,
          bookingReference: booking.reference,
          listingTitle: booking.listingId?.title,
          startDate: booking.startDate,
          endDate: booking.endDate,
          total: `₦${booking.total.toLocaleString('en-NG')}`,
          paymentDeadline: paymentDeadline.toLocaleString('en-NG')
        })
    );

    const populated = await Booking.findById(
      approved._id
    ).populate('listingId');

    return res.json({
      booking: cleanBooking(
        populated,
        populated.listingId
      ),

      message: 'Booking approved. The renter now has 15 minutes to complete payment.'
    });
  } catch (error) {
    console.error(
      'Approve booking error:',
      error
    );

    return res.status(500).json({
      message: 'Could not approve booking.'
    });
  }
});

/*
|--------------------------------------------------------------------------
| PATCH /api/bookings/:id/decline
|--------------------------------------------------------------------------
| Declines an unpaid owner-approval request. An optional alternative date
| is suggested to the renter; it is never booked automatically.
|--------------------------------------------------------------------------
*/
router.patch('/:id/decline', auth, async (req, res) => {
  try {
    const bookingId = req.params.id;

    if (!isValidObjectId(bookingId)) {
      return res.status(400).json({
        message: 'Invalid booking ID.'
      });
    }

    await expireOwnerApprovalRequests();

    const booking = await Booking.findById(bookingId)
      .populate('listingId');

    if (!booking) {
      return res.status(404).json({
        message: 'Booking not found.'
      });
    }

    const isAdmin =
      req.user.role === 'admin' ||
      req.userRoles?.includes('admin');

    if (
      !isAdmin &&
      String(booking.ownerId) !== String(req.user._id)
    ) {
      return res.status(403).json({
        message: 'You are not allowed to decline this booking.'
      });
    }

    if (booking.status !== 'pending_owner_approval') {
      return res.status(409).json({
        message: `This request is no longer awaiting approval (${booking.status}).`
      });
    }

    const body = req.body || {};

    const declineReason =
      String(body.reason || '').trim().slice(0, 500);

    const suggestedAvailableDate =
      body.suggestedAvailableDate || null;

    if (
      suggestedAvailableDate &&
      !isValidDateOnly(suggestedAvailableDate)
    ) {
      return res.status(400).json({
        message: 'Suggested date must use YYYY-MM-DD format.'
      });
    }

    if (
      suggestedAvailableDate &&
      new Date(`${suggestedAvailableDate}T00:00:00Z`) <
        startOfTodayUtc()
    ) {
      return res.status(400).json({
        message: 'Suggested date cannot be in the past.'
      });
    }

    const declined = await Booking.findOneAndUpdate(
      {
        _id: booking._id,
        status: 'pending_owner_approval'
      },
      {
        $set: {
          status: 'rejected',
          ownerRespondedAt: new Date(),
          ownerDeclinedAt: new Date(),
          declineReason,
          suggestedAvailableDate
        }
      },
      {
        new: true
      }
    );

    if (!declined) {
      return res.status(409).json({
        message: 'This request has already been responded to.'
      });
    }

    const renter = await User.findById(booking.renterId);

    await sendEmailSafely(
      'Renter booking declined email',
      () =>
        sendRenterBookingDeclinedEmail({
          email: renter?.email,
          name: renter?.name,
          bookingReference: booking.reference,
          listingTitle: booking.listingId?.title,
          startDate: booking.startDate,
          endDate: booking.endDate,
          declineReason,
          suggestedAvailableDate
        })
    );

    const populated = await Booking.findById(
      declined._id
    ).populate('listingId');

    return res.json({
      booking: cleanBooking(
        populated,
        populated.listingId
      ),

      message: 'Booking request declined. The renter has been notified.'
    });
  } catch (error) {
    console.error(
      'Decline booking error:',
      error
    );

    return res.status(500).json({
      message: 'Could not decline booking.'
    });
  }
});

/*
|--------------------------------------------------------------------------
| POST /api/bookings/:id/pay
|--------------------------------------------------------------------------
| Initializes Paystack only after the owner has approved the request.
|--------------------------------------------------------------------------
*/
router.post('/:id/pay', auth, async (req, res) => {
  let booking = null;

  try {
    const bookingId = req.params.id;

    if (!isValidObjectId(bookingId)) {
      return res.status(400).json({
        message: 'Invalid booking ID.'
      });
    }

    booking = await Booking.findById(bookingId)
      .populate('listingId');

    if (!booking) {
      return res.status(404).json({
        message: 'Booking not found.'
      });
    }

    if (
      String(booking.renterId) !==
      String(req.user._id)
    ) {
      return res.status(403).json({
        message: 'You are not allowed to pay for this booking.'
      });
    }

    const expectedStatus =
      booking.bookingMode === 'instant'
        ? 'instant_awaiting_payment'
        : 'approved_awaiting_payment';

    if (booking.status !== expectedStatus) {
      return res.status(409).json({
        message: 'This booking is not currently eligible for payment.'
      });
    }

    if (isPaymentHoldExpired(booking)) {
      booking.status = 'expired';
      await booking.save();

      return res.status(410).json({
        message: 'The 15-minute payment window has expired. Please submit a new request.'
      });
    }

    const owner = await User.findById(booking.ownerId);

    const subaccountCode =
      owner?.payout?.verified === true
        ? owner?.payout?.subaccountCode
        : null;

    if (
      !subaccountCode ||
      !/^ACCT_[A-Za-z0-9]+$/.test(String(subaccountCode))
    ) {
      return res.status(409).json({
        message: 'The landlord payout account is not verified. Please contact the owner.'
      });
    }

    // Mark as pending_payment before calling Paystack so the existing
    // 15-minute expiry and verification lifecycle continues to apply.
    const updated = await Booking.findOneAndUpdate(
      {
        _id: booking._id,
        status: expectedStatus,
        expiresAt: {
          $gt: new Date()
        }
      },
      {
        $set: {
          status: 'pending_payment'
        }
      },
      {
        new: true
      }
    );

    if (!updated) {
      return res.status(409).json({
        message: 'This payment window has expired or payment has already started.'
      });
    }

    booking = updated;

    const paymentMode = getPaymentMode();

    booking.paymentEnvironment = paymentMode.mode;
    await booking.save();

    let payment;

    try {
      payment = await initializePayment({
        email: req.user.email,
        amount: booking.total,
        reference: booking.reference,
        subaccountCode,
        bearer: 'account',

        metadata: {
          bookingId: String(booking._id),
          listingId: String(
            booking.listingId?._id ||
            booking.listingId
          ),
          renterId: String(req.user._id),
          ownerId: String(booking.ownerId),
          subtotal: booking.subtotal,
          platformFee: booking.platformFee,
          landlordEarnings: booking.landlordEarnings,
          currency: 'NGN'
        }
      });

      if (
        !payment ||
        !payment.authorization_url ||
        payment.reference !== booking.reference
      ) {
        throw new Error(
          'Paystack returned an incomplete or mismatched payment response.'
        );
      }
    } catch (paymentError) {
      console.error(
        'Paystack initialization error:',
        paymentError
      );

      booking.status = 'failed';
      await booking.save();

      return res.status(502).json({
        message: 'Could not initialize payment. Please contact support before trying again.'
      });
    }

    return res.json({
      booking: cleanBooking(
        booking,
        booking.listingId
      ),

      payment: {
        authorizationUrl: payment.authorization_url,
        accessCode: payment.access_code,
        reference: payment.reference
      },

      paymentMode
    });
  } catch (error) {
    console.error(
      'Initialize approved booking payment error:',
      error
    );

    return res.status(500).json({
      message: 'Could not initialize booking payment.'
    });
  }
});

/*
|--------------------------------------------------------------------------
| POST /api/bookings/verify/:reference
|--------------------------------------------------------------------------
| Verifies the Paystack payment.
|
| Only the renter who owns the booking can verify payment.
|--------------------------------------------------------------------------
*/
router.post(
  '/verify/:reference',
  auth,
  async (req, res) => {
    try {
      const reference = req.params.reference;

      if (!isValidReference(reference)) {
        return res.status(400).json({
          message: 'Invalid payment reference.'
        });
      }

      const booking = await Booking.findOne({
        reference
      })
        .populate('listingId')
        .populate('renterId')
        .populate('ownerId');

      if (!booking) {
        return res.status(404).json({
          message: 'Booking not found.'
        });
      }

      // Only the renter who created this booking may verify payment.
      if (
        String(
          booking.renterId?._id ||
          booking.renterId
        ) !== String(req.user._id)
      ) {
        return res.status(403).json({
          message: 'You are not allowed to verify this booking.'
        });
      }

      // Idempotent handling for already completed payment.
      if (
        [
          'paid',
          'confirmed',
          'completed'
        ].includes(booking.status)
      ) {
        return res.json({
          booking: cleanBooking(
            booking,
            booking.listingId
          ),

          verification: {
            reference: booking.reference,
            status: 'success',
            amount: Math.round(
              booking.total * 100
            )
          }
        });
      }

      // Only pending payments and genuinely expired payment holds can be verified.
      const holdExpired =
        isPaymentHoldExpired(booking);

      if (
        booking.status === 'failed' &&
        !holdExpired
      ) {
        return res.status(400).json({
          message: 'This booking failed before its payment hold expired. Please contact Rentify support if you believe a payment was made.'
        });
      }

      if (
        booking.status !== 'pending_payment' &&
        booking.status !== 'failed'
      ) {
        return res.status(400).json({
          message: `Cannot verify payment for booking with status ${booking.status}.`
        });
      }

      let verification;

      try {
        verification = await verifyPayment(reference);
      } catch (verificationError) {
        console.error(
          'Paystack verification error:',
          verificationError
        );

        return res.status(502).json({
          message: 'Could not verify payment with Paystack. Please try again.'
        });
      }

      // Paystack transaction must report success.
      if (verification?.status !== 'success') {
        if (booking.status === 'pending_payment') {
          booking.status = 'failed';
          await booking.save();
        }

        return res.status(400).json({
          message: 'Paystack payment was not successful.'
        });
      }

      // Reference must match exactly.
      if (
        verification.reference !== booking.reference
      ) {
        console.error(
          'Paystack reference mismatch:',
          {
            expected: booking.reference,
            received: verification.reference
          }
        );

        return res.status(400).json({
          message: 'Payment reference does not match this booking. Please contact Rentify support.'
        });
      }

      // Paystack amount is in the smallest currency unit.
      const expectedAmount = Math.round(
        booking.total * 100
      );

      const verifiedAmount = Number(
        verification.amount
      );

      if (
        !Number.isFinite(verifiedAmount) ||
        verifiedAmount !== expectedAmount
      ) {
        console.error(
          'Paystack amount mismatch:',
          {
            expected: expectedAmount,
            received: verification.amount
          }
        );

        return res.status(400).json({
          message: 'Payment amount does not match this booking. Please contact Rentify support.'
        });
      }

      // When Paystack provides currency, require NGN.
      if (
        verification.currency &&
        verification.currency !== 'NGN'
      ) {
        return res.status(400).json({
          message: 'Payment currency does not match this booking. Please contact Rentify support.'
        });
      }

      // Recheck availability and record payment atomically.
      let session;
      let verificationOutcome = null;
      let verifiedBookingState = null;

      try {
        session = await mongoose.startSession();

        await session.withTransaction(async () => {
          // Reset results in case MongoDB retries the transaction.
          verificationOutcome = null;
          verifiedBookingState = null;

          const currentBooking = await Booking.findById(
            booking._id
          ).session(session);

          if (!currentBooking) {
            verificationOutcome = 'missing';
            return;
          }

          // Another verification request may already have completed.
          if (
            ['paid', 'confirmed', 'completed'].includes(
              currentBooking.status
            )
          ) {
            verificationOutcome = 'already_paid';
            verifiedBookingState = currentBooking;
            return;
          }

          if (
            !['pending_payment', 'failed'].includes(
              currentBooking.status
            )
          ) {
            verificationOutcome = 'invalid_status';
            return;
          }

          const currentHoldExpired =
            isPaymentHoldExpired(currentBooking);

          if (
            currentBooking.status === 'failed' &&
            !currentHoldExpired
          ) {
            verificationOutcome = 'invalid_status';
            return;
          }

          const listing = await Listing.findById(
            currentBooking.listingId
          ).session(session);

          if (!listing) {
            verificationOutcome = 'missing_listing';
            return;
          }

          const activeStatuses = [
            'pending_owner_approval',
            'approved_awaiting_payment',
            'pending_payment',
            'paid',
            'confirmed'
          ];

          // Only an expired hold needs to reclaim dates.
          if (currentHoldExpired) {
            const otherBookings = await Booking.find({
              _id: { $ne: currentBooking._id },
              listingId: listing._id,
              status: { $in: activeStatuses },
              startDate: { $lt: currentBooking.endDate },
              endDate: { $gt: currentBooking.startDate }
            })
              .select('_id')
              .session(session);

            const datesNowBlocked =
              hasAvailabilityBlockOverlap(
                listing,
                currentBooking.startDate,
                currentBooking.endDate
              );

            if (
              otherBookings.length > 0 ||
              datesNowBlocked
            ) {
              currentBooking.paymentReceivedAt = new Date();

              await currentBooking.save({ session });

              verificationOutcome = 'dates_unavailable';
              verifiedBookingState = currentBooking;
              return;
            }
          }

          /*
           * Shared listing-level guard.
           * This coordinates late payment verification with
           * owner-created availability blocks and new bookings.
           */
          const guardedListing = await Listing.findOneAndUpdate(
            { _id: listing._id },
            {
              $inc: {
                availabilityVersion: 1
              }
            },
            {
              new: true,
              session
            }
          );

          if (!guardedListing) {
            throw new Error(
              'Could not secure listing availability during payment verification.'
            );
          }

          currentBooking.status = 'paid';
          currentBooking.paidAt = new Date();

          await currentBooking.save({ session });

          verificationOutcome = 'paid';
          verifiedBookingState = currentBooking;
        });
      } finally {
        if (session) {
          await session.endSession();
        }
      }

      if (verificationOutcome === 'dates_unavailable') {
        booking.paymentReceivedAt =
          verifiedBookingState.paymentReceivedAt;

        return res.status(409).json({
          message: 'Your payment was received, but the booking hold expired and these dates are no longer available. Please contact Rentify support for assistance with a refund.'
        });
      }

      if (
        verificationOutcome === 'missing' ||
        verificationOutcome === 'missing_listing'
      ) {
        return res.status(404).json({
          message: 'The booking or its listing could not be found.'
        });
      }

      if (verificationOutcome === 'invalid_status') {
        return res.status(409).json({
          message: 'This booking can no longer be verified in its current status. Please contact Rentify support.'
        });
      }

      if (
        !['paid', 'already_paid'].includes(
          verificationOutcome
        )
      ) {
        throw new Error(
          'Unexpected payment verification transaction result.'
        );
      }

      // Keep the populated booking document used by the
      // existing notifications and response code in sync.
      booking.status = verifiedBookingState.status;
      booking.paidAt = verifiedBookingState.paidAt;

      // Another verification request already completed this payment.
      // Return without sending duplicate messages or emails.
      if (verificationOutcome === 'already_paid') {
        return res.json({
          booking: cleanBooking(
            booking,
            booking.listingId
          ),

          verification: {
            reference: booking.reference,
            status: 'success',
            amount: Math.round(
              booking.total * 100
            )
          }
        });
      }


      // Existing system message.
      const existingSystemMessage =
        await Message.findOne({
          bookingId: booking._id,
          from: 'system'
        });

      if (!existingSystemMessage) {
        await Message.create({
          bookingId: booking._id,

          listingId:
            booking.listingId?._id ||
            booking.listingId,

          from: 'system',

          text: 'Booking payment confirmed. Please keep communication on Rentify for safety and support.'
        });
      }

      // Renter payment confirmation email.
      // Email failure must never break successful payment.
      await sendEmailSafely(
        'Payment confirmation email',
        () =>
          sendPaymentConfirmationEmail({
            email: booking.renterId?.email,
            name: booking.renterId?.name,
            bookingReference: booking.reference,
            listingTitle: booking.listingId?.title,
            startDate: booking.startDate,
            endDate: booking.endDate,
            total: booking.total
          })
      );

      // Owner new paid booking email.
      // Email failure must never break successful payment.
      await sendEmailSafely(
        'Owner new booking email',
        () =>
          sendOwnerNewBookingEmail({
            email: booking.ownerId?.email,
            name: booking.ownerId?.name,
            bookingReference: booking.reference,
            listingTitle: booking.listingId?.title,
            renterName: booking.renterId?.name,
            startDate: booking.startDate,
            endDate: booking.endDate,
            total: booking.total
          })
      );

      return res.json({
        booking: cleanBooking(
          booking,
          booking.listingId
        ),

        verification: {
          reference: verification.reference,
          status: verification.status,
          amount: verification.amount
        }
      });
    } catch (error) {
      console.error(
        'Verify booking payment error:',
        error
      );

      return res.status(500).json({
        message: 'Could not verify booking payment.'
      });
    }
  }
);

/*
|--------------------------------------------------------------------------
| PATCH /api/bookings/:id/status
|--------------------------------------------------------------------------
| Only the listing owner/admin can manage booking lifecycle statuses.
|
| Payment status itself comes only from Paystack verification.
|--------------------------------------------------------------------------
*/
router.patch(
  '/:id/status',
  auth,
  async (req, res) => {
    try {
      await completeExpiredBookings();
      await expirePendingBookings();

      const bookingId = req.params.id;

      if (!isValidObjectId(bookingId)) {
        return res.status(400).json({
          message: 'Invalid booking ID.'
        });
      }

      const body = req.body || {};
      const requestedStatus = body.status;

      const booking =
        await Booking.findById(bookingId);

      if (!booking) {
        return res.status(404).json({
          message: 'Booking not found.'
        });
      }

      // Only owner/admin can manage booking status.
      const isAdmin =
        req.user.role === 'admin' ||
        req.userRoles?.includes('admin');

      const isOwner =
        String(booking.ownerId) ===
        String(req.user._id);

      if (!isAdmin && !isOwner) {
        return res.status(403).json({
          message: 'You are not allowed to update this booking.'
        });
      }

      const allowedStatuses = [
        'confirmed',
        'cancelled',
        'completed'
      ];

      if (
        !allowedStatuses.includes(requestedStatus)
      ) {
        return res.status(400).json({
          message: 'Invalid booking status.'
        });
      }

      /*
       * Valid lifecycle transitions:
       *
       * paid       -> confirmed | cancelled
       * confirmed  -> completed | cancelled
       * completed/cancelled -> no changes
       */
      const validTransition =
        (
          booking.status === 'paid' &&
          [
            'confirmed',
            'cancelled'
          ].includes(requestedStatus)
        ) ||
        (
          booking.status === 'confirmed' &&
          [
            'completed',
            'cancelled'
          ].includes(requestedStatus)
        );

      if (!validTransition) {
        return res.status(400).json({
          message: `Cannot change booking status from ${booking.status} to ${requestedStatus}`
        });
      }

      /*
       * A paid booking whose rental period has already ended
       * cannot be confirmed after the fact.
       */
      if (
        requestedStatus === 'confirmed' &&
        booking.status === 'paid' &&
        new Date(`${booking.endDate}T00:00:00Z`) <= new Date()
      ) {
        booking.status = 'completed';
      } else {
        booking.status = requestedStatus;
      }

      await booking.save();

      await booking.populate('listingId');
      await booking.populate('renterId');
      await booking.populate('ownerId');

      // Notify renter about booking lifecycle changes.
      if (
        [
          'confirmed',
          'cancelled',
          'completed'
        ].includes(booking.status)
      ) {
        await sendEmailSafely(
          `Renter ${booking.status} email`,
          () =>
            sendBookingStatusEmail({
              email: booking.renterId?.email,
              name: booking.renterId?.name,
              bookingReference: booking.reference,
              listingTitle: booking.listingId?.title,
              status: booking.status,
              startDate: booking.startDate,
              endDate: booking.endDate
            })
        );
      }

      // Notify owner when a booking is cancelled.
      if (booking.status === 'cancelled') {
        await sendEmailSafely(
          'Owner cancellation email',
          () =>
            sendBookingStatusEmail({
              email: booking.ownerId?.email,
              name: booking.ownerId?.name,
              bookingReference: booking.reference,
              listingTitle: booking.listingId?.title,
              status: booking.status,
              startDate: booking.startDate,
              endDate: booking.endDate
            })
        );
      }

      return res.json({
        booking: cleanBooking(
          booking,
          booking.listingId
        )
      });
    } catch (error) {
      console.error(
        'Update booking status error:',
        error
      );

      return res.status(500).json({
        message: 'Could not update booking status.'
      });
    }
  }
);

export default router;
