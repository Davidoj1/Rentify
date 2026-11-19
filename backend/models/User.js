
import mongoose from 'mongoose';

const payoutSchema = new mongoose.Schema(
  {
    provider: {
      type: String,
      default: 'Paystack'
    },

    accountName: {
      type: String,
      default: ''
    },

    bankName: {
      type: String,
      default: ''
    },

    bankCode: {
      type: String,
      default: ''
    },

    maskedAccountNumber: {
      type: String,
      default: ''
    },

    subaccountCode: {
      type: String,
      default: ''
    },

    verified: {
      type: Boolean,
      default: false
    },

    verifiedAt: {
      type: Date,
      default: null
    }
  },
  {
    _id: false
  }
);

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true
    },

    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      index: true
    },

    phone: {
      type: String,
      default: ''
    },

    password: {
      type: String,
      required: true
    },

    /*
     * Primary / legacy role.
     *
     * Kept because the existing Rentify backend still uses
     * this field for some authorization checks.
     */
    role: {
      type: String,
      enum: ['renter', 'owner', 'admin'],
      default: 'renter'
    },

    /*
     * Account capabilities.
     *
     * Normal new renter:
     *   ['renter']
     *
     * Unified renter + owner:
     *   ['renter', 'owner']
     *
     * Owner-only account:
     *   ['owner']
     *
     * Owner can later enable renting, becoming:
     *   ['owner', 'renter']
     */
    roles: {
      type: [String],
      enum: ['renter', 'owner', 'admin'],
      default: ['renter']
    },

    /*
     * Current account experience.
     *
     * renting = renter side
     * hosting = owner side
     */
    activeMode: {
      type: String,
      enum: ['renting', 'hosting'],
      default: 'renting'
    },

    verified: {
      type: Boolean,
      default: false
    },

    avatar: {
      type: String,
      default: ''
    },

    bio: {
      type: String,
      default: ''
    },

    /*
     * Landlord Paystack payout information.
     *
     * Full bank account numbers are not stored here.
     * Only verified account details and the Paystack
     * subaccount reference are retained.
     */
    payout: {
      type: payoutSchema,
      default: () => ({})
    }
  },
  {
    timestamps: true
  }
);

export default mongoose.model('User', userSchema);
