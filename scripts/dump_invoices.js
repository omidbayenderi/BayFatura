import fs from 'fs';
import path from 'path';
import os from 'os';

async function getAccessToken() {
    const configPath = path.join(os.homedir(), '.config/configstore/firebase-tools.json');
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            client_id: '563584335869-fgrhgmd47bqnekij5i8b5pr03ho849e6.apps.googleusercontent.com',
            client_secret: 'j9iVZfS8kkCEFUPaAeJV0sAi',
            refresh_token: config.tokens.refresh_token,
            grant_type: 'refresh_token'
        })
    });
    const tokenData = await tokenRes.json();
    return tokenData.access_token || config.tokens.access_token;
}

const TARGETS = [
    { project: 'bayfatura-staging', db: '(default)' },
    { project: 'bayfatura-b283c', db: '(default)' },
    { project: 'bayfatura-b283c', db: 'bayfatura-eu' },
];

async function dump() {
    const token = await getAccessToken();
    const allInvoices = [];

    for (const t of TARGETS) {
        console.log(`Dumping ${t.project} / ${t.db}...`);
        const url = `https://firestore.googleapis.com/v1/projects/${t.project}/databases/${t.db}/documents:runQuery`;
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'invoices', allDescendants: true }] } })
        });
        if (!res.ok) {
            console.log(`Skip ${t.project}/${t.db}: ${res.status}`);
            continue;
        }
        const data = await res.json();
        for (const item of data) {
            if (!item.document) continue;
            const doc = item.document;
            const f = doc.fields || {};
            allInvoices.push({
                project: t.project,
                db: t.db,
                path: doc.name,
                id: doc.name.split('/').pop(),
                invoiceNumber: f.invoiceNumber?.stringValue || '',
                recipientName: f.recipientName?.stringValue || f.customerName?.stringValue || f.clientName?.stringValue || '',
                total: f.total?.doubleValue ?? f.total?.integerValue ?? f.total?.stringValue ?? null,
                date: f.date?.stringValue || f.createdAt?.stringValue || '',
                userId: f.userId?.stringValue || '',
                tenantId: f.tenantId?.stringValue || '',
                isDeleted: f.isDeleted?.booleanValue ?? false
            });
        }
    }

    fs.writeFileSync('scripts/invoices_dump.json', JSON.stringify(allInvoices, null, 2));
    console.log(`Toplam ${allInvoices.length} fatura scripts/invoices_dump.json dosyasına kaydedildi.`);
}

dump().catch(console.error);
