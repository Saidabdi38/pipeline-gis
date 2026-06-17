# Pipeline GPS Tracker

Django project for tracking pipelines and importing GPX GPS routes.

## Latest fixes

- Import GPS page imports **one GPX file at a time only**.
- Removed selected-pipeline import from the GPX import form.
- Removed group/multiple GPX import from the GPX import form.
- Fixed `NameError: name 'timezone' is not defined`.
- One GPX file creates or updates one pipeline.
- Pipeline Name is created from the filename, for example `M1_L14_...gpx` becomes `M1/L14`.
- Main Line is only the M-number, for example `M1`, `M2`, `M3`.
- Full original filename stays in Description.
- Manual length is not changed by GPX import.

## How to import one GPX file

1. Open `/import-gps/`.
2. Choose one `.gpx` file.
3. Optional: tick **Clear existing points** if you are re-importing the same pipeline and want to replace the old GPS points.
4. Click **Import GPX File**.

Example:

- File: `M1_L14_4&2_4764_C._Dr_Yasin_217,54.gpx`
- Pipeline Name: `M1/L14`
- Main Line: `M1`
- Description: `M1_L14_4&2_4764_C._Dr_Yasin_217,54`

## Run

```bash
python manage.py migrate
python manage.py runserver
```


Update: Single GPX import now always replaces old GPS points for the same pipeline to prevent duplicates. The GPS Points menu shows a pipeline summary first; open a pipeline to see its coordinate points.

## Map Configuration

A new **Map Configuration** page is available from the top menu under **Main → Map Configuration**.
Use it to adjust map element styling without editing CSS or JavaScript:

- Pipeline label font size
- Pipeline label text color
- Pipeline label background color and opacity
- Active / maintenance / damaged / inactive pipeline line colors
- Pipeline line thickness
- GPS point color and size
- Issue marker color

After updating the project, run migrations:

```bash
python manage.py migrate
```
