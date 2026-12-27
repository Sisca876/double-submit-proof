# double-submit-proof

Demo mencegah pengiriman formulir ganda (double submit), misalnya akibat klik berulang atau pengiriman ulang saat permintaan pertama masih diproses.

## Isi demo

- `test.mjs` — file demo/pengujian yang diunggah ke repo ini.

## Menjalankan

```bash
node test.mjs
```

## Prinsip pencegahan

1. Nonaktifkan tombol kirim segera setelah formulir dikirim.
2. Gunakan penanda (guard) agar handler submit tidak berjalan dua kali.
3. Untuk operasi penting, dukung perlindungan di sisi server, misalnya dengan kunci idempotensi, agar permintaan yang terduplikasi tidak membuat data ganda.
