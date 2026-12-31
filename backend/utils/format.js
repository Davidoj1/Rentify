export function safeUser(u) {
  if (!u) return null;

  /*
   * Backwards compatibility:
   * Old accounts may not have the new roles array.
   */
  const roles =
    Array.isArray(u.roles) && u.roles.length
      ? u.roles
      : [u.role || 'renter'];

  return {
    id: String(u._id),
    name: u.name,
    email: u.email,
    phone: u.phone,
    role: u.role,
    roles,
    activeMode: u.activeMode || 'renting',
    verified: u.verified,
    avatar: u.avatar
  };
}

export function cleanListing(l) {
  if (!l) return null;

  return {
    id: String(l._id),
    ownerId: String(l.ownerId),
    title: l.title,
    category: l.category,
    price: l.price,
    bookingMode: l.bookingMode || 'request',
    location: l.location,
    rating: l.rating,
    images: l.images || [],
    amenities: l.amenities || [],
    description: l.description || '',
    rules: l.rules || '',
    // Full availability records are returned only by the protected owner endpoint.
    available: l.available,
    status: l.status
  };
}

export function cleanBooking(b, listing = null) {
  if (!b) return null;

  const renter =
    b.renterId &&
    typeof b.renterId === 'object' &&
    b.renterId.name
      ? safeUser(b.renterId)
      : null;

  const owner =
    b.ownerId &&
    typeof b.ownerId === 'object' &&
    b.ownerId.name
      ? safeUser(b.ownerId)
      : null;

  return {
    id: String(b._id),
    listingId: String(b.listingId?._id || b.listingId),
    renterId: String(b.renterId?._id || b.renterId),
    ownerId: String(b.ownerId?._id || b.ownerId),
    renter,
    owner,
    startDate: b.startDate,
    endDate: b.endDate,
    days: b.days,
    subtotal: b.subtotal,
    platformFee: b.platformFee,
    landlordEarnings: b.landlordEarnings,
    total: b.total,
    currency: b.currency || 'NGN',
    reference: b.reference,
    paymentEnvironment: b.paymentEnvironment || null,
    status: b.status,
    bookingMode: b.bookingMode || 'request',
    expiresAt: b.expiresAt,
    ownerResponseExpiresAt: b.ownerResponseExpiresAt,
    paidAt: b.paidAt,
    listing: listing
      ? cleanListing(listing)
      : b.listingId?.title
        ? cleanListing(b.listingId)
        : undefined
  };
}


