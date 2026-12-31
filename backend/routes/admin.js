
import express from 'express';

import { auth, requireRole } from '../middleware/auth.js';

import User from '../models/User.js';
import Listing, { LISTING_CATEGORIES } from '../models/Listing.js';
import Booking from '../models/Booking.js';

const router = express.Router();

// All admin endpoints require an authenticated admin account.
router.use(auth, requireRole('admin'));

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getPagination(req) {
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(
    100,
    Math.max(1, Number.parseInt(req.query.limit, 10) || 20)
  );

  return {
    page,
    limit,
    skip: (page - 1) * limit
  };
}

// GET /api/admin/overview
router.get('/overview', async (req, res) => {
  try {
    const [
      totalUsers,
      totalOwners,
      totalRenters,
      totalAdmins,
      totalListings,
      totalBookings,
      ownerListings,
      categoryCounts,
      listingStatusCounts,
      bookingStatusCounts,
      allPaidBookingCount,
      livePaidBookingCount,
      financialResults,
      latePaymentCount
    ] = await Promise.all([
      User.countDocuments(),

      User.countDocuments({
        $or: [
          { role: 'owner' },
          { roles: 'owner' }
        ]
      }),

      // Owners can also rent, as defined by Rentify's role logic.
      User.countDocuments({
        $or: [
          { role: 'renter' },
          { roles: 'renter' },
          { role: 'owner' },
          { roles: 'owner' }
        ]
      }),

      User.countDocuments({
        $or: [
          { role: 'admin' },
          { roles: 'admin' }
        ]
      }),

      Listing.countDocuments(),
      Booking.countDocuments(),

      Listing.countDocuments({
        status: 'active'
      }),

      Listing.aggregate([
        {
          $group: {
            _id: '$category',
            count: { $sum: 1 }
          }
        }
      ]),

      Listing.aggregate([
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 }
          }
        }
      ]),

      Booking.aggregate([
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 }
          }
        }
      ]),

      // All verified paid bookings, including historical test bookings.
      Booking.countDocuments({
        paidAt: { $type: 'date' }
      }),

      // Verified live payments only.
      Booking.countDocuments({
        paymentEnvironment: 'live',
        paidAt: { $type: 'date' }
      }),

      // Only bookings with a verified payment timestamp
      // are included in these financial totals.
      Booking.aggregate([
        {
          $match: {
            paymentEnvironment: 'live',
            paidAt: { $type: 'date' }
          }
        },
        {
          $group: {
            _id: null,
            grossBookingValue: { $sum: '$subtotal' },
            platformCommission: { $sum: '$platformFee' },
            ownerEarnings: { $sum: '$landlordEarnings' }
          }
        }
      ]),

      // These are late-payment records that need separate review.
      Booking.countDocuments({
        paymentReceivedAt: { $type: 'date' },
        paidAt: { $exists: false }
      })
    ]);

    const categoryMap = new Map(
      categoryCounts.map(item => [item._id, item.count])
    );

    const listingStatusMap = new Map(
      listingStatusCounts.map(item => [item._id, item.count])
    );

    const bookingStatusMap = new Map(
      bookingStatusCounts.map(item => [item._id, item.count])
    );

    const financials = financialResults[0] || {
      grossBookingValue: 0,
      platformCommission: 0,
      ownerEarnings: 0
    };

    return res.json({
      overview: {
        users: {
          total: totalUsers,
          owners: totalOwners,
          renters: totalRenters,
          admins: totalAdmins
        },

        listings: {
          total: totalListings,
          active: ownerListings,
          byCategory: LISTING_CATEGORIES.map(category => ({
            category,
            count: categoryMap.get(category) || 0
          })),
          byStatus: {
            pending: listingStatusMap.get('pending') || 0,
            active: listingStatusMap.get('active') || 0,
            suspended: listingStatusMap.get('suspended') || 0
          }
        },

        bookings: {
          total: totalBookings,
          paid: allPaidBookingCount,
          byStatus: {
            pending_owner_approval:
              bookingStatusMap.get('pending_owner_approval') || 0,
            approved_awaiting_payment:
              bookingStatusMap.get('approved_awaiting_payment') || 0,
            pending_payment:
              bookingStatusMap.get('pending_payment') || 0,
            paid: bookingStatusMap.get('paid') || 0,
            confirmed: bookingStatusMap.get('confirmed') || 0,
            rejected: bookingStatusMap.get('rejected') || 0,
            expired: bookingStatusMap.get('expired') || 0,
            cancelled: bookingStatusMap.get('cancelled') || 0,
            completed: bookingStatusMap.get('completed') || 0,
            failed: bookingStatusMap.get('failed') || 0
          }
        },

        finance: {
          currency: 'NGN',
          grossBookingValue: financials.grossBookingValue,
          platformCommission: financials.platformCommission,
          ownerEarnings: financials.ownerEarnings,
          paidBookings: livePaidBookingCount,
          latePaymentRecordsNeedingReview: latePaymentCount
        }
      },

      generatedAt: new Date()
    });
  } catch (error) {
    console.error('Admin overview error:', error);

    return res.status(500).json({
      message: 'Could not load the admin overview.'
    });
  }
});

// GET /api/admin/users
router.get('/users', async (req, res) => {
  try {
    const { page, limit, skip } = getPagination(req);
    const search = String(req.query.search || '').trim();
    const role = String(req.query.role || '').trim().toLowerCase();

    const filter = {};

    if (search) {
      const expression = new RegExp(escapeRegex(search), 'i');

      filter.$or = [
        { name: expression },
        { email: expression },
        { phone: expression }
      ];
    }

    if (['renter', 'owner', 'admin'].includes(role)) {
      const roleConditions = [
        { role },
        { roles: role }
      ];

      if (role === 'renter') {
        roleConditions.push(
          { role: 'owner' },
          { roles: 'owner' }
        );
      }

      if (filter.$or) {
        filter.$and = [
          { $or: filter.$or },
          { $or: roleConditions }
        ];
        delete filter.$or;
      } else {
        filter.$or = roleConditions;
      }
    }

    const [users, total] = await Promise.all([
      User.find(filter)
        .select('-password -payout')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),

      User.countDocuments(filter)
    ]);

    return res.json({
      users,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Admin users error:', error);

    return res.status(500).json({
      message: 'Could not load users.'
    });
  }
});

// GET /api/admin/listings
router.get('/listings', async (req, res) => {
  try {
    const { page, limit, skip } = getPagination(req);
    const search = String(req.query.search || '').trim();
    const status = String(req.query.status || '').trim();
    const category = String(req.query.category || '').trim();

    const filter = {};

    if (['pending', 'active', 'suspended'].includes(status)) {
      filter.status = status;
    }

    if (LISTING_CATEGORIES.includes(category)) {
      filter.category = category;
    }

    if (search) {
      const expression = new RegExp(escapeRegex(search), 'i');

      filter.$or = [
        { title: expression },
        { location: expression },
        { category: expression }
      ];
    }

    const [listings, total] = await Promise.all([
      Listing.find(filter)
        .populate('ownerId', 'name email')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),

      Listing.countDocuments(filter)
    ]);

    return res.json({
      listings,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Admin listings error:', error);

    return res.status(500).json({
      message: 'Could not load listings.'
    });
  }
});

// GET /api/admin/bookings
router.get('/bookings', async (req, res) => {
  try {
    const { page, limit, skip } = getPagination(req);
    const search = String(req.query.search || '').trim();
    const status = String(req.query.status || '').trim();

    const filter = {};

    if (Booking.schema.path('status').enumValues.includes(status)) {
      filter.status = status;
    }

    if (search) {
      filter.reference = new RegExp(
        escapeRegex(search),
        'i'
      );
    }

    const [bookings, total] = await Promise.all([
      Booking.find(filter)
        .populate('listingId', 'title category location')
        .populate('renterId', 'name email')
        .populate('ownerId', 'name email')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),

      Booking.countDocuments(filter)
    ]);

    return res.json({
      bookings,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Admin bookings error:', error);

    return res.status(500).json({
      message: 'Could not load bookings.'
    });
  }
});

export default router;
