# AadOS Zillow helper (Chrome extension)

Zillow blocks AadOS's server from opening the renter "phone contact info" pages. This extension reads the
contact in your own logged-in Chrome instead and sends it to the AadOS Leads tab.

- Runs only on `https://www.zillow.com/rental-manager/inquiry-contact*`; reads the page, changes nothing.
- Posts `{url, name, phone, email}` to `<AadOS>/emails/leads/browser` with the helper token.
- AadOS matches it to the Zillow lead email(s) by inquiry id or the renter's full name.

Install: `chrome://extensions` → Developer mode → Load unpacked → this folder. Options: AadOS URL + token from
AadOS Settings → AJOps → Zillow helper.
