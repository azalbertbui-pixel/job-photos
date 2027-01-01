# Job Photos

Contractors scan a job's QR code and add photos from their phone. Each photo is stamped with their name, the date and the time, then saved to that job's Google Drive folder in a subfolder for the day.

- `index.html`: the page the QR codes open
- `admin.html`: create jobs, print QR codes, archive finished jobs
- `google-script/Code.gs`: runs in your Google account and saves the photos to Drive

GitHub Pages hosts the web pages. Google Apps Script does the saving. Both are free.

## Part 1: Google Drive

1. Sign in to the Google account that should own this, then open <https://script.google.com> and choose **New project**. Name it "Job Photos".
2. Delete the sample code, paste in everything from `google-script/Code.gs`, and save.
3. Open **Project Settings** (the gear) > **Script Properties** > **Add script property**. Name it `ADMIN_PASSWORD`. For the value, make up a new password of at least 10 characters. Save.
4. Choose **Deploy** > **New deployment**, and pick the type **Web app**.
   - Execute as: **Me**
   - Who has access: **Anyone** (not "Anyone with Google account")
5. Choose **Deploy** and authorize it. Google asks for access to your Drive because the script saves files there. On a personal Gmail you may see "Google hasn't verified this app", because you are the developer. Choose **Advanced** to continue.
6. Copy the **Web app URL**, which ends in `/exec`, and put it between the quotes in `config.js`.

If "Anyone" is not offered, your company's Google admin blocks it. Use a personal Gmail instead, and share each job folder with that Gmail as an Editor.

## Part 2: GitHub

1. Create a new **public** repository named `job-photos`.
2. Upload everything in this folder to it.
3. Open **Settings** > **Pages**. Under **Branch**, pick `main` and `/ (root)`, then save.
4. After a minute or two, the admin page is at `https://YOUR-USERNAME.github.io/job-photos/admin.html`. Bookmark it.

Create QR codes only from that address. A code points to wherever the admin page was opened, so renaming the repository or your GitHub username breaks printed codes.

## Good to know

- Anyone with a job's QR code or link can add photos to that job. They cannot see the folder, its photos or other jobs. Use **Archive** when the work is finished: the job moves to the Archived list and its code stops accepting photos until you restore it.
- Photos wait on the page until the contractor taps **Upload**, so they can remove mistakes first. Uploaded photos can only be deleted in Drive.
- Photos are resized to 3200 pixels on the long side.
- If the signal drops, photos being uploaded stay in the phone's browser and finish when it returns, or when the same link is opened again. Photos not sent yet are also kept, ready to upload.
- Camera roll photos use the date they were taken. If a photo has no date, the stamp says "Uploaded" with the current date and time.

## Changing the Google script later

Paste the new code, then choose **Deploy** > **Manage deployments** > edit (pencil) > Version: **New version** > **Deploy**. This keeps the same URL. A *new* deployment gets a different URL.
