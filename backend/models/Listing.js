import mongoose from 'mongoose';

export const LISTING_CATEGORIES = [
  'Shortlet Apartments',
  'Vehicles',
  'Equipment',
  'Warehouses',
  'Event Spaces/Centers',
  'Others'
];

// Owner-managed availability blocks.
// endDate is exclusive, meaning it is the checkout date
// and is not counted as an unavailable night.
const availabilityBlockSchema = new mongoose.Schema(
  {
    startDate: {
      type: String,
      required: true
    },
    endDate: {
      type: String,
      required: true
    },
    type: {
      type: String,
      enum: ['booked', 'blocked', 'maintenance'],
      required: true
    },
    note: {
      type: String,
      trim: true,
      maxlength: 300,
      default: ''
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    createdAt: {
      type: Date,
      default: Date.now
    }
  },
  { _id: true }
);

const listingSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    title: { type: String, required: true },
    category: {
      type: String,
      enum: LISTING_CATEGORIES,
      default: 'Shortlet Apartments',
      required: true
    },
    price: { type: Number, required: true },
    bookingMode: {
      type: String,
      enum: ['request', 'instant'],
      default: 'request'
    },
    location: { type: String, required: true },
    rating: { type: Number, default: 0 },
    images: [{ type: String }],
    amenities: [{ type: String }],
    description: { type: String, default: '' },
    rules: { type: String, default: '' },

    // Owner-managed calendar availability.
    availabilityBlocks: {
      type: [availabilityBlockSchema],
      default: []
    },

    // Used to coordinate concurrent availability changes.
    availabilityVersion: {
      type: Number,
      default: 0
    },

    // Existing listing availability field — preserved.
    available: { type: Boolean, default: true },

    status: {
      type: String,
      enum: ['pending', 'active', 'suspended'],
      default: 'active'
    }
  },
  { timestamps: true }
);

export default mongoose.model('Listing', listingSchema);
