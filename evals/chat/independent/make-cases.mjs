import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";

// Each scenario is written and labelled before inference. Capitalization and
// name length vary across instances without changing what the sentence means.
const names = [
  "mivanta rujasma", "qesindra", "yolvarin darsalena", "breyani kuswita", "salvanta",
  "lervina haimora", "vaskino", "derlani mangsera", "tiravendi", "qasmira nurevan",
  "orvanto lidarma", "zelvani", "fenrik arvanjaya", "meravita lasnuri", "wendario",
  "dionarta kerselina", "nevrani", "alvarito demasir", "marnita velandri", "hamriven",
  "nasvila kermanto", "virliana desmari", "rusvanto", "tilmara gerwana", "kamriven",
  "serlina avandesa", "danvitra korsena", "lavrendi", "jelvara remastri", "pervando",
  "zenvani harlita", "norvian", "brenvila tamsari", "rasvanto nurdema", "levrista",
  "darmavino velmisa", "suryandri levrana", "revanto", "silmira zansari", "farvani",
];
const ambiguity = ["Mega", "Sari", "Ayu", "Palu", "Dewi", "Bulan", "Fajar", "Indah", "Nuri", "Melati", "Intan", "Dini"];
const punctuated = ["syevra-lin", "narev d’lamir", "darsvani a. sermita", "ñavira kusmari",
  "fayrénza", "ahmad rizvendra al-qadiri", "mei-lan zhou", "sivarna binti lavreno"];
const scenarios = {
  "delivery": [
    "min paketku kemaren diselipin ke pagar sama <a>, minta bukti fotonya dong",
    "baru nyampe komplek. <a> taruh kardusnya di mana ya, aku lg di pos",
    "di resi tertulis delivered tp <a> masih nunggu di lobby dari jam 2",
    "motor yg dianter <a> bukan orderanku. bisa diambil lg ga?",
    "titip sebelah aja asal <a> yang pegang, orang rumah lagi kosong",
    "yang keluar gang tadi <a> apa kurir lain? barangnya belum aku cek",
    "tracking stuck di transit, terakhir aku dm <a> hari rabu",
    "tolong jangan antar siang, <a> baru standby habis magrib",
    "resi SHIP-5FQ-4A8 dibilang udah selesai. ketemu <a> di cabang mana?",
    "kayaknya <a> udh coba telp, di sini sinyal jelek bgt",
    "kalo udah di loker kabarin <a> aja, aku gabisa buka app",
    "dusnya diserahin ke <a> trus dipindah <b> ke gudang",
    "salah titik, <a> pins itu di seberang jalan, bukan pintu belakang",
    "<a> cuma ngambil satu dus tadi padahal nota ada tiga",
  ],
  "refund-payment": [
    "refund masuk ke walletnya <a> sementara yg bayar kemaren aku",
    "di notifikasi bank masih pending. <a> udah coba bayar kedua kali",
    "butuh approval <a> dulu sebelum voucher yang lama dibatalin",
    "rekap pembayaran dari <a> beda sama angka di aplikasi",
    "habis telepon <a>, dana baliknya boleh lewat saldo aja",
    "bisa tolong relay ke <a> invoice FE-26QX-77? tampilan PDF kosong",
    "<a> nitip info totalnya udah dipotong ongkir atau belum",
    "barusan <a> bilang kartu udah didebit tapi halaman pembayaran error",
    "bukti dari <a> sama punya <b> kebalik, tolong cek waktunya",
    "close tiket do not process dulu, <a> masih cari lembar pengembalian",
  ],
  "account-support": [
    "<a> masih ga bisa masuk walau kode baru udh dikirim",
    "aku biasanya masuk bareng <a> pas shift sore, sekarang aplikasinya error",
    "sudah coba private tab lalu lempar ke <a>, tetap muncul blank",
    "ticket diambil alih <a> semalem tp ga ada balasan di thread",
    "dari dulu akun ini dipake <a>, ganti pemiliknya gimana prosedurnya?",
    "helpdesk nyuruh <a> clear cache dua kali. menu pengaturan ilang",
    "admin cek ulang, username di formnya <a> masuk ke kolom billing",
    "chat awalnya dipegang <a>, pas aku relog dibales <b>",
    "untuk sementara cuma <a> bisa akses halaman transaksi",
    "jadi solusinya <a> masuk dari hp lain dulu sambil nunggu tiket diperbaiki?",
  ],
  "mixed-and-noisy": [
    "cc <a> for pickup pls, today last chance sebelum case auto close",
    "assigned 2 <a> b4 lunch, now queue empty but no notif",
    "bntu fnya <a> dlu!!! dia lg shift sore nih 🙏",
    "tx rejected / escalated to <a>; retry once after 18.00",
    "💬 <a> tuh yg ngasih kode booking td? sry kepencet hapus",
    "mksd ak bkn cancel. <a> req gnti alamat, yg lain biar ttp",
    "RT urgent >> ping <a> | order <b> wrong item | owner busy",
    "Kmn y <a> ini smpe skrg blm ada kabar2, bsa tlg cek?",
    "customer said <a> would reimburse but finance says masih pending",
    "btw <a> udh ok-in. tp adminnya <b> blm respon",
  ],
  "ambiguous-short": [
    "pagi ini <a> yang beresin antreannya, nanti aku cek lagi",
    "aku dapet chat dari <a> soal warna yang ada di stok",
    "<a> belum transfer buat pesanan yang dibawa tadi",
    "kantor cabang sempat minta <a> kirim foto ulang",
    "yang pegang nota kuning itu <a>, kamu ada kontaknya?",
    "bisa tag <a> di sini aja? buat dua kardus salah ukuran",
    "setelah <a> update, posisi barangnya malah hilang dari tracking",
    "berkas itu dipinjem <a> dua minggu lalu dan belum balik",
  ],
  "punctuated-names": [
    "barusan dibilangin <a>, pengiriman ikut gelombang terakhir",
    "coba konfirmasi lewat <a> sebelum invoice kedua dikirim",
    "dari <a> katanya ada dua dus yang ketuker",
    "yang nunggu di pintu A <a> atau <b>? besok diulang",
    "format label kemaren pakai <a>, hasil cetaknya kepotong",
    "emoji dulu 📤 lalu kontak <a> kalau email gagal dibuka",
  ],
  "threads": [
    "08:33 pelanggan: pesanan ORD-QZ6 belum dateng\n08:37 CS: kurir di luar area, coba kabarin <a>\n08:39 pelanggan: <a> lagi di gedung depan\n08:42 CS: nanti <b> jemput kardus di depan apotek, saya update resinya",
    "pelanggan: refund ke saldo gagal lagi ☹️\nCS: <a> dari finance sedang review ya\npelanggan: kemaren <b> janji selesai sebelum sore\nCS: saya minta <a> cek tombol pembatalannya\npelanggan: kalau gagal minta tiket baru aja",
    "10:05 User: akses kasir kok hilang?\n10:12 Support: ini akun yang kemaren dipindah oleh <a>?\n10:14 User: iya, tapi <b> masih bisa login\n10:39 Support: sudah saya ping <a>, tunggu 15 menit lalu refresh",
    "CS: paket salah ukuran akan kami pickup\npelanggan: siang ga ada orang, titip ke <a> lantai bawah\nCS: bisa minta <b> bantu scan form pengembalian?\npelanggan: <a> udah kasih foto tapi blur semua\nCS: coba minta foto dari angle lain ya",
    "Buyer: is order ready?\nAgent: masih dipacking, <a> nunggu surat jalan\nBuyer: pls ping <b> for invoice copy juga\nAgent: nanti <a> update di thread ini, no need create ticket lagi",
    "pelanggan: tiket lama kok auto close?\nCS: perubahan dari <a> belum kesimpan di histori\npelanggan: tadi <b> yang terima screenshot\nCS: oke aku sambungkan dua laporan biar bisa dicek ulang",
    "laporan masuk 07:10 — ukuran di app berbeda\nadmin: <a> sudah unggah bukti kemaren\nfinance: refund menunggu <b> konfirmasi biaya\nadmin: kalau <a> setuju langsung buat memo baru",
    "customer: ada order tertahan di loker\nsupport: minta <a> cek panel, jangan cabut listrik dulu\ncustomer: sudah nih, <b> standby dekat kotak\nsupport: kirim waktu terakhir dibuka ke <a> dan tunggu konfirmasi",
  ],
};

const negatives = {
  "no-names-products": [
    "beli pewangi melati dua, aroma mawar yang kemaren kemanisan",
    "sari jeruknya bocor pas dibuka, boleh tukar rasa apel?",
    "pengen warna biru mega, ukuran S ada di cabang pinggir kota?",
    "gantinya pilih tipe Fajar Plus sama filter cadangan satu",
    "resep minuman bulan madu itu udah discontinue ya?",
    "label Indah Blossom kebalik sama ukuran gelasnya",
    "paket seri Dewi-XL yang mau kubalikin, dus masih aman",
    "varian Intan Putih ini stok minggu depan belum tentu ada",
    "pesan gula aren dan sirup nuri, kirim pake kardus besar",
    "saya cuma beli keripik pisang dan biskuit bulan, ada bonus?",
    "yang 250ml itu refill bukan botol baru, jangan dikirim yang salah",
    "paket Basic Plus belum muncul di checkout, tulisan tombolnya abu-abu",
  ],
  "no-names-places-orgs": [
    "refund baru masuk dari Bank Nusantara Jaya, beda sama saldo app",
    "kirim ke hub Palu, jangan diterusin ke titik lain dulu",
    "cabang Pasar Pagi tutup, ambilnya pindah ke terminal lama",
    "pesanan dari PT Lembah Rona sudah ditandai terkirim",
    "surat retur ke kantor CV Langit Selatan, dekat toko alat tulis",
    "ada pengumuman dari Tim Kendali Layanan soal jadwal besok",
    "posko utara bilang kendaraan baru tiba menjelang sore",
    "minta pickup di Jalan Melati, pagar putih sebelah kios cat",
    "transfer lewat Koperasi Bintang Harapan belum kebaca di mutasi",
    "boleh dititipkan ke Klinik Sehat Rona asal masih buka",
    "toko Ayu Indah tutup cepat, order perlu dialihkan ke gudang",
    "delivery dari Stasiun Dini Hari ke gedung Melati sudah selesai",
  ],
  "no-names-ops": [
    "checkpoint QRIS-VERIFY-A masih merah, refresh setelah sepuluh detik",
    "mulai dari tiket KX-441, SOP berubah: cek nomor segel sebelum refund",
    "log: Service Unavailable at POST /portal/restore, retry queued",
    "reset OTP paling cepat 90 detik, jangan klik kirim ulang terus",
    "11.43 [WARN] invoice upload timeout; check local DNS and retry",
    "sri-01 itu nama node di cluster, bukan nama akun pelanggan",
    "di CSV cuma ada kolom guest, refund_status, source, attempt_count",
    "set webhook ke mode sandbox, prod masih di-disable sampai besok",
    "PIN gagal setelah app update, callback balik ke halaman awal",
    "please check payload 'status=pending' sama idempotency key",
    "label order TEMP-FJR-001 gagal cetak, kode batangnya kosong",
    "kalo auto-close jalan, please jangan close tab sebelum laporan tersimpan",
    "via chat aja, email botnya belum ngirim konfirmasi sama sekali",
    "tunggu notifikasi perubahan alamat, biasanya stuck pas jam sibuk",
    "hub pusat belum terima barang. coba cek sekitar jam asar ya",
    "request ganti password sudah masuk, pakai tombol yang di email",
    "kok fitur tukar poin hilang setelah update aplikasi tadi?",
    "pesanan dibatalkan otomatis, tapi promo ongkir masih kepotong",
    "bisa minta resend format PDF terbaru? barcode ga kebaca",
    "saya baru clear cache, sekarang tab transaksi keluar sendiri",
  ],
  "no-names-threads": [
    "08:10 pelanggan: refund gagal lagi\n08:15 CS: pakai saldo toko dulu, sedang ada pemeliharaan\n08:20 pelanggan: oke, saldo lama masih bisa dipakai kan?\n08:25 CS: masih, cek di menu transaksi",
    "buyer: wrong item received\nagent: upload photo of the label pls\nbuyer: scanner app doesn't work on this phone\nagent: screenshot kode booking aja",
    "CS: pengiriman ke Palu tertunda karena penerbangan batal\npelanggan: jadi ambil di Terminal Utara bisa?\nCS: boleh kalau sudah dapat notifikasi masuk gudang",
    "admin: cabang Melati belum scan paket\ngudang: datangnya habis jam makan siang\nadmin: kalau belum sampai malam, pindah antrean ke tomorrow",
    "agent: turn off auto-renew dari menu billing\nuser: menu itu ga ada di HP\nagent: buka lewat browser desktop lalu perbarui halaman",
    "CS: produk varian Sari Lemon habis\npelanggan: tukar ke Fajar Jeruk kalau bisa\nCS: boleh, konfirmasi ukuran dan pilihan ongkir dulu",
  ],
};

const cases = [];
function shape(name, variant) {
  if (variant === 1) return name.replace(/(^|\s)\p{L}/gu, (m) => m.toUpperCase());
  if (variant === 2) return name.toUpperCase();
  return name.toLowerCase();
}
for (const [group, texts] of Object.entries(scenarios)) {
  const pool = group === "ambiguous-short" ? ambiguity : group === "punctuated-names" ? punctuated : names;
  for (const [i, source] of texts.entries()) {
    for (let variant = 0; variant < 4; variant++) {
      const a = shape(pool[(i * 7 + variant * 3) % pool.length], variant);
      const b = shape(pool[(i * 7 + variant * 3 + 1 + variant) % pool.length], (variant + 1) % 4);
      let text = "";
      let cursor = 0;
      const spans = [];
      for (const match of source.matchAll(/<([ab])>/g)) {
        const value = match[1] === "a" ? a : b;
        text += source.slice(cursor, match.index);
        const start = text.length;
        text += value;
        spans.push({ start, end: text.length, value });
        cursor = match.index + match[0].length;
      }
      text += source.slice(cursor);
      cases.push({ id: group + "-" + i + "-" + variant, group, scenario: group + "-" + i, text, spans });
    }
  }
}
for (const [group, texts] of Object.entries(negatives)) {
  for (const [i, text] of texts.entries()) {
    cases.push({ id: group + "-" + i, group, scenario: group + "-" + i, text, spans: [] });
  }
}
assert.equal(new Set(cases.map((item) => item.text)).size, cases.length);
for (const item of cases) {
  let end = 0;
  for (const span of item.spans) {
    assert.ok(span.start >= end);
    assert.equal(item.text.slice(span.start, span.end), span.value);
    end = span.end;
  }
}
const output = cases.map((item) => JSON.stringify(item)).join("\n") + "\n";
writeFileSync(new URL("./cases.jsonl", import.meta.url), output);
console.log(JSON.stringify({ texts: cases.length, scenarios: new Set(cases.map((x) => x.scenario)).size, names: cases.reduce((n, x) => n + x.spans.length, 0), noNames: cases.filter((x) => !x.spans.length).length }));
