import mongoose from 'mongoose';

const bookingSchema = new mongoose.Schema(
  {
    listingId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Listing',
      required: true,
      index: true
    },

    renterId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },

    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },

    bookingMode: {
      type: String,
      enum: ['request', 'instant'],
      default: 'request'
    },

    startDate: { type: String, required: true },
    endDate: { type: String, required: true },
    days: { type: Number, required: true },

    subtotal: { type: Number, required: true },
    platformFee: { type: Number, required: true },
    landlordEarnings: { type: Number, default: 0 },

    // The renter pays the advertised rental subtotal only.
    total: { type: Number, required: true },
    currency: { type: String, default: 'NGN' },

    reference: {
      type: String,
      required: true,
      unique: true,
      index: true
    },

    paymentEnvironment: {
      type: String,
      enum: ['test', 'live'],
      default: null,
      index: true
    },

    // Existing payment expiry field. Preserve its current usage.
    expiresAt: {
      type: Date,
      required: true,
      index: true
    },

    paymentReceivedAt: { type: Date },

    status: {
      type: String,
      enum: [
        'pending_owner_approval',
        'approved_awaiting_payment',
        'instant_awaiting_payment',
        'pending_payment',
        'paid',
        'confirmed',
        'rejected',
        'expired',
        'cancelled',
        'completed',
        'failed'
      ],
      default: 'pending_payment',
      index: true
    },

    // Owner approval workflow.
    ownerResponseExpiresAt: {
      type: Date,
      default: null,
      index: true
    },

    ownerRespondedAt: {
      type: Date,
      default: null
    },

    ownerApprovedAt: {
      type: Date,
      default: null
    },

    ownerDeclinedAt: {
      type: Date,
      default: null
    },

    // Optional explanation when an owner declines.
    declineReason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: ''
    },

    // Optional date suggested by the owner for another booking.
    suggestedAvailableDate: {
      type: String,
      default: null
    },

    paidAt: { type: Date }
  },
  { timestamps: true }
);

export default mongoose.model('Booking', bookingSchema);
