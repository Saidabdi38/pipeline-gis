from decimal import Decimal
from datetime import date, datetime
import csv
import io
import json
import re
import xml.etree.ElementTree as ET
import math
from urllib.parse import urlencode
from django.contrib import messages
from django.contrib.auth.decorators import login_required
from django.http import JsonResponse
from django.db.models import Max, Count
from django.utils import timezone
from django.views.decorators.http import require_POST
from django.shortcuts import get_object_or_404, redirect, render
from django.urls import reverse
from django.views.decorators.csrf import csrf_exempt
from .forms import MainLineForm, BoreholeForm, BoreholeGPSPointForm, PointForm, PointGPSForm, PipelineLabelOffsetForm, PipelineLabelRepeatForm, PipelineMapStyleForm, PipelineForm, PipelinePointForm, PipelineIssueForm, MaintenanceTaskForm, GPSImportForm, PipelineImportForm, MapStyleConfigForm, SimpleGPSImportForm
from .models import Pipeline, PipelinePoint, PipelineIssue, MaintenanceTask, MainLine, Xaafad, Borehole, Point, PointGPS, MapStyleConfig


def _redirect_to_last_page(view_name):
    """Redirect to a list page and tell the client-side paginator to open the last page.

    Used after imports so the newly created records are visible immediately instead
    of returning to page 1.
    """
    return redirect(f"{reverse(view_name)}?page=last")




def _parse_date_or_today(value):
    if value in (None, ''):
        return date.today()
    raw = str(value).strip()
    for fmt in ('%Y-%m-%d', '%m/%d/%Y', '%d/%m/%Y', '%d-%m-%Y', '%m-%d-%Y'):
        try:
            return datetime.strptime(raw, fmt).date()
        except ValueError:
            pass
    return date.today()


def _parse_decimal_or_zero(value):
    if value in (None, ''):
        return Decimal('0')
    raw = str(value).strip().replace(',', '')
    try:
        return Decimal(raw)
    except Exception:
        return Decimal('0')




def _coordinate_value(point, field_name):
    """Return a Decimal/float coordinate from either a dict or model object."""
    if isinstance(point, dict):
        return point.get(field_name)
    return getattr(point, field_name)


def _distance_between_points_meters(a, b):
    """Calculate distance in meters between two GPS points using Haversine formula."""
    lat1 = _coordinate_value(a, 'latitude')
    lon1 = _coordinate_value(a, 'longitude')
    lat2 = _coordinate_value(b, 'latitude')
    lon2 = _coordinate_value(b, 'longitude')
    if lat1 in (None, '') or lon1 in (None, '') or lat2 in (None, '') or lon2 in (None, ''):
        return Decimal('0.00')

    lat1 = float(lat1)
    lon1 = float(lon1)
    lat2 = float(lat2)
    lon2 = float(lon2)

    radius_m = 6371000.0
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lambda = math.radians(lon2 - lon1)

    value = math.sin(d_phi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2) ** 2
    distance = radius_m * 2 * math.atan2(math.sqrt(value), math.sqrt(1 - value))
    return Decimal(str(distance)).quantize(Decimal('0.01'))


def _route_length_meters(points):
    """Calculate total route length in meters from ordered points."""
    ordered_points = list(points)
    if len(ordered_points) < 2:
        return Decimal('0.00')

    total = Decimal('0.00')
    previous = ordered_points[0]
    previous_sequence = _coordinate_value(previous, 'sequence') or 1

    for current in ordered_points[1:]:
        current_sequence = _coordinate_value(current, 'sequence') or previous_sequence + 1
        # A large sequence gap means a GPX segment break, so do not draw/calculate a false connecting line.
        try:
            sequence_gap = int(current_sequence) - int(previous_sequence)
        except Exception:
            sequence_gap = 1
        if sequence_gap <= 100:
            total += _distance_between_points_meters(previous, current)
        previous = current
        previous_sequence = current_sequence

    return total.quantize(Decimal('0.01'))


def _update_pipeline_length_from_points(pipeline):
    """Update pipeline.length using all saved route points."""
    points = pipeline.points.all().order_by('sequence', 'id')
    pipeline.length = _route_length_meters(points)
    pipeline.save(update_fields=['length'])
    return pipeline.length

def _status_value(value):
    allowed = {'active', 'maintenance', 'damaged', 'inactive'}
    raw = (str(value).strip().lower() if value not in (None, '') else 'active')
    return raw if raw in allowed else 'active'




def _read_uploaded_text(uploaded_file):
    """Read uploaded CSV text with common encodings from Excel/Windows."""
    data = uploaded_file.read()
    for encoding in ('utf-8-sig', 'utf-8', 'cp1252', 'latin-1'):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return data.decode('utf-8', errors='replace')

def _parse_pipeline_csv(uploaded_file):
    text = _read_uploaded_text(uploaded_file)
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise ValueError('CSV file has no header row.')
    rows = []
    for raw_row in reader:
        row = {str(k).strip().lower(): v for k, v in raw_row.items() if k is not None}
        name = _pick(row, ['name', 'pipeline', 'pipeline_name', 'code'])
        if not name:
            continue
        rows.append({
            'name': str(name).strip(),
            'description': str(_pick(row, ['description', 'desc', 'details']) or '').strip(),
            'main_line': str(_pick(row, ['main_line', 'main line', 'mainline', 'main']) or '').strip(),
            'xaafad': str(_pick(row, ['xaafad', 'neighborhood', 'village', 'area']) or '').strip(),
            'length': _parse_decimal_or_zero(_pick(row, ['length', 'length_m', 'length meters', 'length_meter'])),
            'register_date': _parse_date_or_today(_pick(row, ['register_date', 'date', 'registered_date'])),
            'status': _status_value(_pick(row, ['status'])),
        })
    return rows

def _decimal_or_none(value):
    if value in (None, ''):
        return None
    return Decimal(str(value).strip())


def _pick(row, names):
    for name in names:
        if name in row and str(row[name]).strip() != '':
            return row[name]
    return None


def _parse_csv_points(uploaded_file, default_accuracy):
    text = _read_uploaded_text(uploaded_file)
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise ValueError('CSV file has no header row.')

    # Normalize headers so files from different tracker apps still work.
    normalized_rows = []
    for raw_row in reader:
        row = {str(k).strip().lower(): v for k, v in raw_row.items() if k is not None}
        normalized_rows.append(row)

    points = []
    for row in normalized_rows:
        lat = _pick(row, ['latitude', 'lat', 'y'])
        lng = _pick(row, ['longitude', 'lng', 'lon', 'long', 'x'])
        if lat is None or lng is None:
            continue
        accuracy = _pick(row, ['accuracy', 'accuracy_m', 'accuracy meters', 'hdop'])
        points.append({
            'latitude': Decimal(str(lat).strip()),
            'longitude': Decimal(str(lng).strip()),
            'accuracy': _decimal_or_none(accuracy) or default_accuracy,
        })
    return points




def _looks_like_gps_list_csv(uploaded_file):
    uploaded_file.seek(0)
    try:
        text = _read_uploaded_text(uploaded_file)
    finally:
        uploaded_file.seek(0)
    first_line = text.splitlines()[0].lower() if text.splitlines() else ''
    return any(name in first_line for name in ('pipeline_name', 'pipeline name', 'pipeline', 'name')) and any(name in first_line for name in ('latitude', 'lat'))


def _parse_gps_list_csv(uploaded_file, default_accuracy):
    """
    Parse a CSV containing many pipelines and their GPS route points.
    Expected useful columns:
    pipeline_name/name/pipeline, main_line, description, register_date, status,
    latitude/lat, longitude/lng/lon, accuracy, sequence.
    """
    text = _read_uploaded_text(uploaded_file)
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise ValueError('CSV file has no header row.')

    grouped = {}
    order = []
    for raw_row in reader:
        row = {str(k).strip().lower(): v for k, v in raw_row.items() if k is not None}
        pipeline_name = _pick(row, ['pipeline_name', 'pipeline name', 'pipeline', 'name', 'names', 'code'])
        lat = _pick(row, ['latitude', 'lat', 'y'])
        lng = _pick(row, ['longitude', 'lng', 'lon', 'long', 'x'])
        if not pipeline_name or lat in (None, '') or lng in (None, ''):
            continue

        pipeline_name = str(pipeline_name).strip()
        if pipeline_name not in grouped:
            grouped[pipeline_name] = {
                'name': pipeline_name,
                'description': str(_pick(row, ['description', 'desc', 'details']) or '').strip(),
                'main_line': str(_pick(row, ['main_line', 'main line', 'mainline', 'main']) or '').strip(),
                'length': _parse_decimal_or_zero(_pick(row, ['length', 'length_m', 'length meters', 'length_meter'])),
                'register_date': _parse_date_or_today(_pick(row, ['register_date', 'date', 'registered_date'])),
                'status': _status_value(_pick(row, ['status'])),
                'points': [],
            }
            order.append(pipeline_name)

        accuracy = _pick(row, ['accuracy', 'accuracy_m', 'accuracy meters', 'hdop'])
        sequence = _pick(row, ['sequence', 'seq', 'order', 'point_no', 'point number'])
        try:
            sequence = int(str(sequence).strip()) if sequence not in (None, '') else None
        except Exception:
            sequence = None

        grouped[pipeline_name]['points'].append({
            'latitude': Decimal(str(lat).strip()),
            'longitude': Decimal(str(lng).strip()),
            'accuracy': _decimal_or_none(accuracy) or default_accuracy,
            'sequence': sequence,
        })

    # Keep pipeline order as it appears in the CSV
    return [grouped[name] for name in order]


def _child_text_without_namespace(parent, child_name):
    """Return text for the first direct child with this local tag name."""
    if parent is None:
        return ''
    for child in list(parent):
        tag = child.tag.split('}', 1)[-1].lower()
        if tag == child_name.lower() and child.text:
            return child.text.strip()
    return ''


def _main_line_from_pipeline_name(*values):
    """Derive the main line code from GPX file/track data.

    Main Line must be the group code only, for example M1, M2, M3.
    It must NOT become L1, L10, L14, etc. because those are line/layer names.

    Examples that return M1:
    - M1_L8_A_2_5217_6552_414.6.gpx
    - M1/L7/2/3817-6563
    - M1-Haanta-X.Xorgoble

    Examples that return empty:
    - L1
    - L14
    - A
    """
    for value in values:
        if not value:
            continue
        text = str(value).strip()
        # Only M + number is treated as a main line. L + number is a pipeline/layer.
        match = re.search(r'(?:^|[^A-Za-z0-9])([Mm]\d+)(?=$|[^A-Za-z0-9])', text)
        if match:
            return match.group(1).upper()
    return ''


def _line_code_from_pipeline_name(*values):
    """Return the L-number part from GPX file/track data, for example L1, L10, L14.

    Supports both normal names like M1_L14_... and names where L and number
    are separated like M1_L_2_5302_6189_68.6.gpx.
    """
    for value in values:
        if not value:
            continue
        text = str(value).strip()
        # First: L13, L10, L4&2, etc.
        match = re.search(r'(?:^|[^A-Za-z0-9])([Ll]\d+(?:&\d+)?)(?=$|[^A-Za-z0-9])', text)
        if match:
            return match.group(1).upper()
        # Second: L is separated from the number: M1_L_2_5302... => L2
        match = re.search(r'(?:^|[^A-Za-z0-9])[Ll][^A-Za-z0-9]+(\d+(?:&\d+)?)(?=$|[^A-Za-z0-9])', text)
        if match:
            return f'L{match.group(1)}'.upper()
    return ''


def _clean_source_name(name):
    """Clean uploaded GPX file names before extracting M/L codes."""
    text = str(name or '').rsplit('.', 1)[0].strip()
    text = re.sub(r'\s*\(\d+\)\s*$', '', text)  # remove Windows copy suffix: (1), (2)
    return text


def _tokenize_gpx_name(value):
    """Split GPX file/track text into useful tokens while preserving codes like 4&2."""
    text = _clean_source_name(value)
    text = text.replace('/', '_').replace('-', '_')
    text = re.sub(r'\s+', '_', text)
    return [token for token in re.split(r'_+', text) if token]


def _is_measurement_token(token):
    """Return True for coordinate/length/order tokens that should not become part of the pipeline name."""
    token = str(token or '').strip()
    if not token:
        return True
    # Common order/count token after the line code: _2_, _3_, etc.
    if re.fullmatch(r'\d+', token):
        return True
    # Coordinates or lengths: 5419, -6729, 133.9, 133.9m, 84.9m, etc.
    if re.fullmatch(r'-?\d+(?:[.,]\d+)?m?', token, flags=re.IGNORECASE):
        return True
    return False


def _name_parts_from_pipeline_name(*values):
    """Extract main line, line code, and optional sub-layer from GPX/file text.

    Required examples:
      M1_L1_B_2_4452_-6729_285.6m.gpx -> M1/L1/B
      M1_L8_A_2_5217_6552_414.6.gpx  -> M1/L8/A
      M1_L14_4&2_4764_...             -> M1/L14/4&2
      M1_L_2_5302_6189_68.6.gpx       -> M1/L2

    The optional sub-layer prevents several GPX files from being merged into one
    incomplete pipeline when they share the same M#/L# group.
    """
    for value in values:
        tokens = _tokenize_gpx_name(value)
        if not tokens:
            continue

        main_line = ''
        line_code = ''
        sub_layer = ''
        line_index = None

        for i, token in enumerate(tokens):
            if not main_line and re.fullmatch(r'[Mm]\d+', token):
                main_line = token.upper()

            # Normal line token: L1, L10, L4&2
            if not line_code and re.fullmatch(r'[Ll]\d+(?:&\d+)?', token):
                line_code = token.upper()
                line_index = i
                break

            # Separated line token: L_2, L_4&2
            if token.upper() == 'L' and i + 1 < len(tokens) and re.fullmatch(r'\d+(?:&\d+)?', tokens[i + 1]):
                line_code = f'L{tokens[i + 1]}'.upper()
                line_index = i + 1
                break

        if main_line and line_code:
            # Optional sub-layer is the first meaningful token after the line code.
            # It keeps A/B and 4&2 segments, but ignores numeric coordinate/length/order tokens.
            for token in tokens[(line_index or 0) + 1:]:
                clean = token.strip()
                if not clean or clean.upper() == main_line or clean.upper() == line_code:
                    continue
                # Keep letter/code sublayers such as A, B, 4&2, 6&4, or small branch numbers.
                if re.fullmatch(r'\d+&\d+', clean):
                    sub_layer = clean.upper()
                    break
                if re.fullmatch(r'\d{1,2}', clean):
                    sub_layer = clean.upper()
                    break
                if re.fullmatch(r'[A-Za-z]+', clean) and not _is_measurement_token(clean):
                    sub_layer = clean.upper()
                    break
                # Stop before long descriptive words; keep the name as M/L.
                # Descriptive text remains in Description.
            return main_line, line_code, sub_layer

    return '', '', ''


def _normalized_pipeline_identity(base_name, raw_name='', description=''):
    """Return (name, main_line_code) from GPX names.

    Visible names are now complete enough not to merge different GPX layers:
      M1_L1_A_... -> M1/L1/A
      M1_L1_B_... -> M1/L1/B
      M1_L10_...  -> M1/L10
      M2_L3_...   -> M2/L3

    Main Line remains only M1/M2/etc.
    """
    main_line, line_code, sub_layer = _name_parts_from_pipeline_name(base_name, raw_name, description)
    if main_line and line_code:
        name = f'{main_line}/{line_code}'
        if sub_layer:
            name = f'{name}/{sub_layer}'
        return name, main_line

    # Fallback to old extraction if the token parser cannot read the file name.
    cleaned_base = _clean_source_name(base_name)
    cleaned_raw = _clean_source_name(raw_name)
    cleaned_desc = _clean_source_name(description)
    main_line = _main_line_from_pipeline_name(cleaned_base, cleaned_raw, cleaned_desc)
    line_code = _line_code_from_pipeline_name(cleaned_base, cleaned_raw, cleaned_desc)
    if main_line and line_code:
        return f'{main_line}/{line_code}', main_line
    fallback = cleaned_raw or cleaned_base or 'Imported GPX Pipeline'
    return fallback, main_line

def _safe_gpx_name(raw_name, fallback):
    raw_name = (raw_name or '').strip()
    return raw_name if raw_name else fallback


def _pipeline_name_from_gpx(base_name, raw_name, description, fallback):
    """Build the visible pipeline name from GPX/file data.

    The visible name must be M1/L1, M1/L10, M1/L14, M2/L1, etc.
    Main Line remains only M1/M2/etc.
    """
    name, _main_line = _normalized_pipeline_identity(base_name, raw_name, description)
    return name or _safe_gpx_name(raw_name, fallback)


def _legacy_pipeline_lookup_names(base_name, raw_name, description, final_name):
    """Names/descriptions used by older imports, so re-import can fix existing rows."""
    values = [final_name]
    for value in (base_name, raw_name, description):
        cleaned = _clean_source_name(value)
        if cleaned:
            values.append(cleaned)
            values.append(cleaned.replace('_', ' '))
            values.append(cleaned.replace('_', '/'))
    # Keep order and remove blanks/duplicates.
    result = []
    seen = set()
    for value in values:
        value = str(value or '').strip()
        if value and value.lower() not in seen:
            result.append(value)
            seen.add(value.lower())
    return result




def _normalise_pipeline_record(pipeline):
    """Fix already imported rows so names/main lines follow the required pattern.

    Required display:
      Name: M1/L1, M1/L10, M2/L4, etc.
      Main Line: M1, M2, etc. only.

    This also repairs older imports where the row name became A, B, L10,
    or where Main Line became None/L10/L14.
    """
    final_name, main_line_code = _normalized_pipeline_identity(
        pipeline.description,
        pipeline.name,
        pipeline.description,
    )
    if not main_line_code:
        return False

    main_line, _ = MainLine.objects.get_or_create(name=main_line_code)
    changed = False
    fields = []

    # Only rename rows when we can build the required M#/L# name.
    # Records that only contain M1/M2 but no L-number are left as they are.
    if final_name and '/' in final_name and pipeline.name != final_name:
        pipeline.name = final_name
        changed = True
        fields.append('name')
    if pipeline.main_line_id != main_line.id:
        pipeline.main_line = main_line
        changed = True
        fields.append('main_line')
    if changed:
        pipeline.save(update_fields=fields)
    return changed


def _normalise_all_imported_pipelines():
    """Repair existing rows when the pipeline list opens.

    The user may already have data imported with older code, so this makes the
    correction visible without deleting the database or re-importing everything.
    """
    for pipeline in Pipeline.objects.select_related('main_line').all():
        _normalise_pipeline_record(pipeline)

def _parse_gpx_groups(uploaded_file, default_accuracy):
    """
    Parse GPX tracks/routes/waypoints into pipeline groups.

    Supported GPX structures:
    - <trk><name>M1/L1</name><desc>Main route</desc><trkseg><trkpt lat="..." lon="..."/></trkseg></trk>
    - <rte><name>M1/L2</name><rtept lat="..." lon="..."/></rte>
    - standalone <wpt> points are grouped using the file name.

    The GPX track/route name becomes the Pipeline.name. If the name is missing,
    a safe name is created from the uploaded filename.
    """
    data = uploaded_file.read()
    root = ET.fromstring(data)
    base_name = uploaded_file.name.rsplit('.', 1)[0]
    groups = []

    def point_from_element(elem, sequence=None):
        lat = elem.attrib.get('lat')
        lng = elem.attrib.get('lon')
        if not lat or not lng:
            return None
        accuracy = default_accuracy
        # Some apps store HDOP in GPX. Convert roughly by leaving it as entered if numeric.
        hdop = _child_text_without_namespace(elem, 'hdop')
        if hdop:
            parsed = _decimal_or_none(hdop)
            if parsed is not None:
                accuracy = parsed
        return {
            'latitude': Decimal(str(lat).strip()),
            'longitude': Decimal(str(lng).strip()),
            'accuracy': accuracy,
            'sequence': sequence,
        }

    track_index = 1
    for trk in root.iter():
        if trk.tag.split('}', 1)[-1].lower() != 'trk':
            continue
        raw_name = _child_text_without_namespace(trk, 'name')
        name = _pipeline_name_from_gpx(base_name, raw_name, _child_text_without_namespace(trk, 'desc'), f'{base_name}-track-{track_index}')
        description = _child_text_without_namespace(trk, 'desc') or _clean_source_name(base_name)
        legacy_names = _legacy_pipeline_lookup_names(base_name, raw_name, description, name)
        points = []
        seq = 1
        for elem in trk.iter():
            if elem.tag.split('}', 1)[-1].lower() == 'trkpt':
                point = point_from_element(elem, seq)
                if point:
                    points.append(point)
                    seq += 1
        if points:
            groups.append({
                'name': name,
                'description': description,
                'main_line': _normalized_pipeline_identity(base_name, raw_name, description)[1],
                'legacy_names': legacy_names,
                'source_base': _clean_source_name(base_name),
                'length': Decimal('0'),
                'register_date': date.today(),
                'status': 'active',
                'points': points,
            })
            track_index += 1

    route_index = 1
    for rte in root.iter():
        if rte.tag.split('}', 1)[-1].lower() != 'rte':
            continue
        raw_name = _child_text_without_namespace(rte, 'name')
        name = _pipeline_name_from_gpx(base_name, raw_name, _child_text_without_namespace(rte, 'desc'), f'{base_name}-route-{route_index}')
        description = _child_text_without_namespace(rte, 'desc') or _clean_source_name(base_name)
        legacy_names = _legacy_pipeline_lookup_names(base_name, raw_name, description, name)
        points = []
        seq = 1
        for elem in rte.iter():
            if elem.tag.split('}', 1)[-1].lower() == 'rtept':
                point = point_from_element(elem, seq)
                if point:
                    points.append(point)
                    seq += 1
        if points:
            groups.append({
                'name': name,
                'description': description,
                'main_line': _normalized_pipeline_identity(base_name, raw_name, description)[1],
                'legacy_names': legacy_names,
                'source_base': _clean_source_name(base_name),
                'length': Decimal('0'),
                'register_date': date.today(),
                'status': 'active',
                'points': points,
            })
            route_index += 1

    # If GPX has only waypoints, group them under the file name.
    waypoints = []
    seq = 1
    for elem in root.iter():
        if elem.tag.split('}', 1)[-1].lower() == 'wpt':
            point = point_from_element(elem, seq)
            if point:
                waypoints.append(point)
                seq += 1
    if waypoints and not groups:
        raw_name = _child_text_without_namespace(root, 'name')
        name = _pipeline_name_from_gpx(base_name, raw_name, _child_text_without_namespace(root, 'desc'), base_name)
        groups.append({
            'name': name,
            'description': _child_text_without_namespace(root, 'desc') or _clean_source_name(base_name),
            'main_line': _normalized_pipeline_identity(base_name, raw_name, _child_text_without_namespace(root, 'desc'))[1],
            'legacy_names': _legacy_pipeline_lookup_names(base_name, raw_name, _child_text_without_namespace(root, 'desc'), name),
            'source_base': _clean_source_name(base_name),
            'length': Decimal('0'),
            'register_date': date.today(),
            'status': 'active',
            'points': waypoints,
        })

    return groups

def _parse_gpx_points(uploaded_file, default_accuracy):
    """Parse ONE GPX file and keep the original GPX route order.

    Important: GPX files can contain several <trkseg> segments. If we flatten
    those segments without a break, the map draws a false connecting line
    between the end of one segment and the start of the next segment. To avoid
    that, this parser leaves a large sequence gap between GPX segments. The
    map JavaScript uses that gap to draw each segment separately.
    """
    data = uploaded_file.read()
    root = ET.fromstring(data)
    points = []

    def make_point(elem, sequence):
        lat = elem.attrib.get('lat')
        lng = elem.attrib.get('lon')
        if not lat or not lng:
            return None
        accuracy = default_accuracy
        hdop = _child_text_without_namespace(elem, 'hdop')
        if hdop:
            parsed = _decimal_or_none(hdop)
            if parsed is not None:
                accuracy = parsed
        return {
            'latitude': Decimal(str(lat).strip()),
            'longitude': Decimal(str(lng).strip()),
            'accuracy': accuracy,
            'sequence': sequence,
        }

    seq = 1
    found_track_segments = False

    # Track segments: keep each <trkseg> separate by leaving a sequence gap.
    for trkseg in root.iter():
        if trkseg.tag.split('}', 1)[-1].lower() != 'trkseg':
            continue
        segment_points = []
        for elem in list(trkseg):
            if elem.tag.split('}', 1)[-1].lower() == 'trkpt':
                point = make_point(elem, seq)
                if point:
                    segment_points.append(point)
                    seq += 1
        if segment_points:
            found_track_segments = True
            points.extend(segment_points)
            seq += 1000  # segment break: prevents false connecting map lines

    if found_track_segments:
        return points

    # Route points: a <rte> is usually one continuous ordered route. If there
    # are multiple routes in one GPX, also separate them with a sequence gap.
    found_routes = False
    for rte in root.iter():
        if rte.tag.split('}', 1)[-1].lower() != 'rte':
            continue
        route_points = []
        for elem in list(rte):
            if elem.tag.split('}', 1)[-1].lower() == 'rtept':
                point = make_point(elem, seq)
                if point:
                    route_points.append(point)
                    seq += 1
        if route_points:
            found_routes = True
            points.extend(route_points)
            seq += 1000

    if found_routes:
        return points

    # Waypoints fallback.
    for elem in root.iter():
        if elem.tag.split('}', 1)[-1].lower() == 'wpt':
            point = make_point(elem, seq)
            if point:
                points.append(point)
                seq += 1
    return points

@login_required
def dashboard(request):
    context = {
        'pipeline_count': Pipeline.objects.count(),
        'point_count': PipelinePoint.objects.count(),
        'issue_count': PipelineIssue.objects.exclude(status='resolved').count(),
        'task_count': MaintenanceTask.objects.exclude(status='done').count(),
        'borehole_count': Borehole.objects.count(),
        'map_point_count': Point.objects.count(),
        'pipelines': Pipeline.objects.all()[:10],
    }
    return render(request, 'pipelines/dashboard.html', context)


@login_required
def pipeline_map(request):
    map_config = MapStyleConfig.get_solo()

    # Embed the map data directly into the page so the visible map elements
    # (pipelines, labels, boreholes and points) are drawn immediately after the
    # page loads. The API endpoint is still kept as a fallback for older pages.
    map_data_json = '{}'
    try:
        map_response = pipeline_geojson(request)
        map_data_json = map_response.content.decode('utf-8')
    except Exception:
        map_data_json = '{}'

    return render(request, 'pipelines/map.html', {
        'map_config': map_config,
        'map_data_json': map_data_json,
    })


@login_required
def pdf_map_report(request):
    """Printable/browser-PDF pipeline map report.

    The PDF report must use the same data source as the live Pipeline Map,
    otherwise map style changes can appear on /map/ but not on /pdf-map/.
    We therefore embed the exact pipeline_geojson payload used by map.js.
    """
    map_data_json = '{}'
    try:
        map_response = pipeline_geojson(request)
        map_data_json = map_response.content.decode('utf-8')
    except Exception:
        map_data_json = '{}'

    return render(request, 'pipelines/pdf_map_report.html', {
        'generated_on': timezone.now(),
        'map_config': MapStyleConfig.get_solo(),
        'map_data_json': map_data_json,
    })


@login_required
def pdf_map_data(request):
    """Return the same live map payload used by /map/.

    Keeping this endpoint aligned with pipeline_geojson makes the PDF report
    reflect current line colors, thickness, label settings, boreholes and points
    immediately after configuration changes.
    """
    return pipeline_geojson(request)



@login_required
def route_record(request):
    main_lines = MainLine.objects.all().order_by('name')
    pipelines = Pipeline.objects.select_related('main_line').all().order_by('main_line__name', 'name', 'id')
    return render(request, 'pipelines/route_record.html', {
        'main_lines': main_lines,
        'pipelines': pipelines,
        'page_title': 'Record Pipeline Route',
        'continue_mode': False,
    })


@login_required
def continue_route_record(request):
    """Continue recording an existing pipeline route using the same UI as Record Route."""
    main_lines = MainLine.objects.all().order_by('name')
    pipelines = (
        Pipeline.objects.select_related('main_line')
        .annotate(gps_count=Count('points'))
        .filter(gps_count__gt=0)
        .order_by('main_line__name', 'name', 'id')
    )
    return render(request, 'pipelines/route_record.html', {
        'main_lines': main_lines,
        'pipelines': pipelines,
        'page_title': 'Continue Record Route',
        'continue_mode': True,
    })


@login_required
def route_points_data(request, pk):
    """Return existing GPS points for a pipeline so mobile recording can continue."""
    pipeline = get_object_or_404(Pipeline.objects.select_related('main_line'), pk=pk)
    points = pipeline.points.all().order_by('sequence', 'id')
    length_m = _update_pipeline_length_from_points(pipeline)
    return JsonResponse({
        'ok': True,
        'pipeline_id': pipeline.id,
        'pipeline_name': pipeline.name,
        'main_line_id': pipeline.main_line_id,
        'length_m': float(length_m),
        'points': [
            {
                'id': point.id,
                'sequence': point.sequence,
                'latitude': float(point.latitude),
                'longitude': float(point.longitude),
                'accuracy': float(point.accuracy) if point.accuracy is not None else None,
            }
            for point in points
        ],
    })


@require_POST
@login_required
def route_point_save(request):
    try:
        payload = json.loads(request.body.decode('utf-8'))
        pipeline_id = payload.get('pipeline_id')
        lat = Decimal(str(payload.get('latitude')))
        lng = Decimal(str(payload.get('longitude')))
        accuracy = Decimal(str(payload.get('accuracy')))

        if accuracy > Decimal('50'):
            return JsonResponse({
                'ok': False,
                'error': f'Accuracy is too weak: {accuracy} meters. Move outside and wait for a better GPS signal.'
            }, status=400)

        pipeline = get_object_or_404(Pipeline, id=pipeline_id)
        current_max = pipeline.points.aggregate(Max('sequence'))['sequence__max'] or 0
        point = PipelinePoint.objects.create(
            pipeline=pipeline,
            point_name=payload.get('point_name', 'Recorded route point'),
            latitude=lat,
            longitude=lng,
            accuracy=accuracy,
            sequence=current_max + 1,
            captured_by=request.user if request.user.is_authenticated else None,
        )
        length_m = _update_pipeline_length_from_points(pipeline)
        return JsonResponse({
            'ok': True,
            'id': point.id,
            'sequence': point.sequence,
            'latitude': float(point.latitude),
            'longitude': float(point.longitude),
            'accuracy': float(point.accuracy),
            'length_m': float(length_m),
        })
    except Exception as exc:
        return JsonResponse({'ok': False, 'error': str(exc)}, status=400)


@login_required
def pipeline_geojson(request):
    data = []
    for pipeline in Pipeline.objects.prefetch_related('points', 'issues'):
        points = list(pipeline.points.all().order_by('sequence'))
        coordinates = [[float(p.longitude), float(p.latitude)] for p in points]
        data.append({
            'id': pipeline.id,
            'name': pipeline.name,
            # map_label is the exact display label that should be shown on maps.
            # Use the actual subline name, including slash suffixes such as L9/A and L17/A,
            # instead of falling back to the parent/main line label L9 or L17.
            'map_label': _line_label_display_name(pipeline),
            'full_label': _line_full_display_name(pipeline),
            'description': pipeline.description,
            'main_line': pipeline.main_line.name if pipeline.main_line else '',
            'length': str(pipeline.length),
            'status': pipeline.status,
            'label_offset_x': getattr(pipeline, 'label_offset_x', 0),
            'label_offset_y': getattr(pipeline, 'label_offset_y', 0),
            'label_repeat_count': getattr(pipeline, 'label_repeat_count', 0),
            'map_label_font_size': getattr(pipeline, 'map_label_font_size', None),
            'map_label_text_color': getattr(pipeline, 'map_label_text_color', '') or '',
            'map_label_background_color': getattr(pipeline, 'map_label_background_color', '') or '',
            'map_label_background_opacity': float(pipeline.map_label_background_opacity) if getattr(pipeline, 'map_label_background_opacity', None) is not None else None,
            'map_line_color': getattr(pipeline, 'map_line_color', '') or '',
            'map_line_weight': getattr(pipeline, 'map_line_weight', None),
            'map_gps_point_color': getattr(pipeline, 'map_gps_point_color', '') or '',
            'map_gps_point_radius': getattr(pipeline, 'map_gps_point_radius', None),
            'coordinates': coordinates,
            'points': [
                {
                    'id': p.id,
                    'name': p.point_name,
                    'lat': float(p.latitude),
                    'lng': float(p.longitude),
                    'accuracy': float(p.accuracy) if p.accuracy else None,
                    'sequence': p.sequence,
                }
                for p in points
            ],
            'issues': [
                {
                    'id': i.id,
                    'issue_type': i.get_issue_type_display(),
                    'lat': float(i.latitude),
                    'lng': float(i.longitude),
                    'status': i.status,
                    'description': i.description,
                }
                for i in pipeline.issues.all()
            ],
        })
    boreholes = []
    for borehole in Borehole.objects.exclude(latitude__isnull=True).exclude(longitude__isnull=True).order_by('name'):
        boreholes.append({
            'id': borehole.id,
            'name': borehole.name,
            'description': borehole.description,
            'lat': float(borehole.latitude),
            'lng': float(borehole.longitude),
            'accuracy': float(borehole.accuracy) if borehole.accuracy else None,
            'map_marker_color': getattr(borehole, 'map_marker_color', '') or '',
            'map_marker_radius': getattr(borehole, 'map_marker_radius', None),
        })

    point_markers = []
    for gps in PointGPS.objects.select_related('point', 'point__main_line').order_by('point__main_line__name', 'point__name', 'sequence'):
        point_markers.append({
            'id': gps.id,
            'point_id': gps.point_id,
            'name': gps.point.name,
            'description': gps.point.description,
            'main_line': gps.point.main_line.name if gps.point.main_line else '',
            'lat': float(gps.latitude),
            'lng': float(gps.longitude),
            'accuracy': float(gps.accuracy) if gps.accuracy else None,
            'sequence': gps.sequence,
            'map_marker_color': getattr(gps.point, 'map_marker_color', '') or '',
            'map_marker_radius': getattr(gps.point, 'map_marker_radius', None),
        })

    return JsonResponse({
        'pipelines': data,
        'boreholes': boreholes,
        'point_markers': point_markers,
        'map_config': MapStyleConfig.get_solo().as_dict(),
    })


@login_required
def map_style_config(request):
    config = MapStyleConfig.get_config() if hasattr(MapStyleConfig, "get_config") else MapStyleConfig.objects.first()
    if config is None:
        config = MapStyleConfig.objects.create()

    pipelines = Pipeline.objects.select_related("main_line").all().order_by("main_line__name", "name", "id")
    boreholes = Borehole.objects.all().order_by("name")
    points = Point.objects.select_related("main_line").all().order_by("main_line__name", "name")

    point_main_lines = []
    for point in points:
        point_main_value = point.main_line.name if point.main_line else "No Main Line"
        if point_main_value not in point_main_lines:
            point_main_lines.append(point_main_value)

    main_lines = []
    for pipeline in pipelines:
        main_value = pipeline.main_line.name if pipeline.main_line else "No Main Line"
        if main_value not in main_lines:
            main_lines.append(main_value)

    # The selected pipeline is the real target for the Labels, Pipeline Lines,
    # tab. First resolve the pipeline by ID, then
    # derive its main line.  This prevents a stale hidden main_line value from
    # causing the form to save or display the wrong subline.
    selected_pipeline_id = request.GET.get("pipeline") or request.POST.get("pipeline")
    selected_pipeline = None
    if selected_pipeline_id:
        try:
            selected_pipeline = pipelines.get(id=selected_pipeline_id)
        except (Pipeline.DoesNotExist, ValueError, TypeError):
            selected_pipeline = None

    selected_main = request.GET.get("main_line") or request.POST.get("main_line")
    if selected_pipeline:
        selected_main = selected_pipeline.main_line.name if selected_pipeline.main_line else "No Main Line"
    if not selected_main and main_lines:
        selected_main = main_lines[0]

    if selected_main == "No Main Line":
        sublines = pipelines.filter(main_line__isnull=True)
    else:
        sublines = pipelines.filter(main_line__name=selected_main)

    if not selected_pipeline and sublines.exists():
        selected_pipeline = sublines.first()

    selected_borehole_id = request.GET.get("borehole") or request.POST.get("borehole")
    selected_borehole = boreholes.filter(id=selected_borehole_id).first() if selected_borehole_id else None
    if not selected_borehole and boreholes.exists():
        selected_borehole = boreholes.first()

    selected_point_id = request.GET.get("point") or request.POST.get("point")
    selected_point_main = request.GET.get("point_main_line") or request.POST.get("point_main_line")
    selected_point = points.filter(id=selected_point_id).first() if selected_point_id else None
    if selected_point:
        selected_point_main = selected_point.main_line.name if selected_point.main_line else "No Main Line"
    if not selected_point_main and point_main_lines:
        selected_point_main = point_main_lines[0]
    if selected_point_main == "No Main Line":
        point_choices = points.filter(main_line__isnull=True)
    else:
        point_choices = points.filter(main_line__name=selected_point_main)
    if not selected_point and point_choices.exists():
        selected_point = point_choices.first()

    config_form = MapStyleConfigForm(request.POST or None, instance=config, prefix="config")
    if selected_borehole:
        config_form.fields["borehole_marker_color"].initial = selected_borehole.map_marker_color or config.borehole_marker_color
        config_form.fields["borehole_marker_radius"].initial = selected_borehole.map_marker_radius or config.borehole_marker_radius
    if selected_point:
        config_form.fields["point_marker_color"].initial = selected_point.map_marker_color or config.point_marker_color
        config_form.fields["point_marker_radius"].initial = selected_point.map_marker_radius or config.point_marker_radius

    line_style_form = PipelineMapStyleForm(request.POST or None, instance=selected_pipeline, prefix="style", map_config=config)
    line_form = PipelineLabelOffsetForm(request.POST or None, instance=selected_pipeline, prefix="line")
    repeat_form = PipelineLabelRepeatForm(request.POST or None, instance=selected_pipeline, prefix="repeat")

    if request.method == "POST":
        action = request.POST.get("action")
        if action == "save_line" and selected_pipeline and line_form.is_valid():
            line_form.save()
            messages.success(request, "Specific line label position saved.")
            return redirect(f"{request.path}?main_line={selected_main}&pipeline={selected_pipeline.id}#specific-line")

        if action == "save_repeat" and selected_pipeline and repeat_form.is_valid():
            repeat_form.save()
            messages.success(request, "Name repeat count saved for the selected line.")
            return redirect(f"{request.path}?main_line={selected_main}&pipeline={selected_pipeline.id}#label-repeat")

        if action == "save_config":
            active_tab = request.POST.get("active_tab") or "labels"
            if active_tab == "pipeline-points":
                active_tab = "lines"
            query_params = {}
            if selected_main:
                query_params["main_line"] = selected_main
            if selected_pipeline:
                query_params["pipeline"] = selected_pipeline.id
            if selected_borehole:
                query_params["borehole"] = selected_borehole.id
            if selected_point_main:
                query_params["point_main_line"] = selected_point_main
            if selected_point:
                query_params["point"] = selected_point.id
            query_string = urlencode(query_params)
            redirect_url = f"{request.path}?{query_string}#{active_tab}" if query_string else f"{request.path}#{active_tab}"

            # Labels and Pipeline Lines are line-specific.
            # Saving these tabs updates only the selected pipeline/subline, not the global map style.
            if active_tab in {"labels", "lines"}:
                if selected_pipeline:
                    try:
                        fields_to_update = []
                        if active_tab == "labels":
                            selected_pipeline.map_label_font_size = int(request.POST.get("style-map_label_font_size") or 0) or None
                            selected_pipeline.map_label_text_color = (request.POST.get("style-map_label_text_color") or "").strip()
                            selected_pipeline.map_label_background_color = (request.POST.get("style-map_label_background_color") or "").strip()
                            opacity = request.POST.get("style-map_label_background_opacity")
                            selected_pipeline.map_label_background_opacity = Decimal(str(opacity)) if opacity not in (None, "") else None
                            fields_to_update = [
                                "map_label_font_size", "map_label_text_color",
                                "map_label_background_color", "map_label_background_opacity"
                            ]
                        elif active_tab == "lines":
                            selected_pipeline.map_line_color = (request.POST.get("style-map_line_color") or "").strip()
                            weight_raw = (request.POST.get("style-map_line_weight") or "").strip()
                            # The UI always displays the effective thickness:
                            # saved value if present, otherwise Main Line = 4 / Subline = 2.
                            # Saving stores the visible value for the selected line.
                            if weight_raw == "":
                                selected_pipeline.map_line_weight = None
                            else:
                                selected_pipeline.map_line_weight = int(weight_raw)
                            fields_to_update = ["map_line_color", "map_line_weight"]
                        selected_pipeline.save(update_fields=fields_to_update)
                        messages.success(request, "Selected line configuration saved.")
                        return redirect(redirect_url)
                    except Exception as exc:
                        messages.error(request, f"Selected line configuration was not saved: {exc}")
                else:
                    messages.error(request, "Selected line configuration was not saved. Please choose a main line and subline.")
            elif active_tab == "boreholes":
                # Save borehole marker settings on the selected borehole only.
                # Do not update the global MapStyleConfig here.
                try:
                    if not selected_borehole:
                        raise ValueError("Please choose a borehole.")
                    color = (request.POST.get("config-borehole_marker_color") or "").strip()
                    radius_raw = request.POST.get("config-borehole_marker_radius")
                    radius = int(radius_raw) if radius_raw not in (None, "") else None
                    if color and (not color.startswith("#") or len(color) not in (4, 7)):
                        raise ValueError("Please choose a valid borehole marker color.")
                    if radius is not None and (radius < 2 or radius > 20):
                        raise ValueError("Borehole marker size must be between 2 and 20.")
                    selected_borehole.map_marker_color = color
                    selected_borehole.map_marker_radius = radius
                    selected_borehole.save(update_fields=["map_marker_color", "map_marker_radius", "updated_at"])
                    messages.success(request, "Selected borehole configuration saved.")
                    return redirect(redirect_url)
                except Exception as exc:
                    messages.error(request, f"Borehole configuration was not saved: {exc}")
            elif active_tab == "points":
                # Save point marker settings on the selected point only.
                # Do not update the global MapStyleConfig here.
                try:
                    if not selected_point:
                        raise ValueError("Please choose a point.")
                    color = (request.POST.get("config-point_marker_color") or "").strip()
                    radius_raw = request.POST.get("config-point_marker_radius")
                    radius = int(radius_raw) if radius_raw not in (None, "") else None
                    if color and (not color.startswith("#") or len(color) not in (4, 7)):
                        raise ValueError("Please choose a valid point marker color.")
                    if radius is not None and (radius < 2 or radius > 20):
                        raise ValueError("Point marker size must be between 2 and 20.")
                    selected_point.map_marker_color = color
                    selected_point.map_marker_radius = radius
                    selected_point.save(update_fields=["map_marker_color", "map_marker_radius", "updated_at"])
                    messages.success(request, "Selected point configuration saved.")
                    return redirect(redirect_url)
                except Exception as exc:
                    messages.error(request, f"Point configuration was not saved: {exc}")
            elif active_tab == "issues":
                try:
                    color = (request.POST.get("config-issue_color") or config.issue_color or "#dc2626").strip()
                    if not color.startswith("#") or len(color) not in (4, 7):
                        raise ValueError("Please choose a valid issue marker color.")
                    config.issue_color = color
                    config.save(update_fields=["issue_color", "updated_at"])
                    messages.success(request, "Issue configuration saved.")
                    return redirect(redirect_url)
                except Exception as exc:
                    messages.error(request, f"Issue configuration was not saved: {exc}")
            else:
                if config_form.is_valid():
                    config_form.save()
                    messages.success(request, "Map configuration saved.")
                    return redirect(redirect_url)
                messages.error(request, "Map configuration was not saved. Please check the highlighted fields.")

    pipeline_display = [(p, _line_label_display_name(p)) for p in sublines]
    selected_pipeline_display = _line_full_display_name(selected_pipeline) if selected_pipeline else ""
    point_display = [(p, p.name) for p in point_choices]
    selected_point_display = f"{selected_point.main_line.name}/{selected_point.name}" if selected_point and selected_point.main_line else (selected_point.name if selected_point else "")

    return render(request, "pipelines/map_style_config.html", {
        "form": config_form,
        "config_form": config_form,
        "line_form": line_form,
        "line_style_form": line_style_form,
        "repeat_form": repeat_form,
        "main_lines": main_lines,
        "selected_main": selected_main,
        "sublines": sublines,
        "pipeline_display": pipeline_display,
        "selected_pipeline": selected_pipeline,
        "selected_pipeline_display": selected_pipeline_display,
        "boreholes": boreholes,
        "selected_borehole": selected_borehole,
        "points": points,
        "point_main_lines": point_main_lines,
        "selected_point_main": selected_point_main,
        "point_display": point_display,
        "selected_point": selected_point,
        "selected_point_display": selected_point_display,
    })


@login_required
def main_line_list(request):
    main_lines = (
        MainLine.objects
        .annotate(subline_count=Count('pipeline'))
        .order_by('name')
    )
    return render(request, 'pipelines/main_line_list.html', {
        'main_lines': main_lines,
        'title': 'Main Lines',
    })


@login_required
def main_line_create(request):
    form = MainLineForm(request.POST or None)
    if form.is_valid():
        form.save()
        messages.success(request, 'Main line created successfully.')
        return redirect('main_line_list')
    return render(request, 'pipelines/main_line_form.html', {
        'form': form,
        'title': 'New Main Line',
    })


@login_required
def main_line_update(request, pk):
    main_line = get_object_or_404(MainLine, pk=pk)
    form = MainLineForm(request.POST or None, instance=main_line)
    if form.is_valid():
        form.save()
        messages.success(request, 'Main line updated successfully.')
        return redirect('main_line_list')
    return render(request, 'pipelines/main_line_form.html', {
        'form': form,
        'main_line': main_line,
        'title': f'Edit Main Line: {main_line.name}',
    })


@login_required
def pipeline_list(request):
    pipelines = Pipeline.objects.select_related('main_line', 'xaafad').all().order_by('id')
    return render(request, 'pipelines/pipeline_list.html', {'pipelines': pipelines})


@login_required
def pipeline_detail(request, pk):
    pipeline = get_object_or_404(Pipeline, pk=pk)
    return render(request, 'pipelines/pipeline_detail.html', {'pipeline': pipeline})


@login_required
def pipeline_update(request, pk):
    pipeline = get_object_or_404(Pipeline, pk=pk)
    form = PipelineForm(request.POST or None, instance=pipeline)
    if form.is_valid():
        form.save()
        messages.success(request, 'Pipeline updated successfully.')
        return redirect('pipeline_list')
    return render(request, 'pipelines/pipeline_form.html', {
        'form': form,
        'pipeline': pipeline,
        'title': f'Edit Pipeline: {pipeline.name}',
    })


@login_required
def gps_points_list(request):
    # Show one row per pipeline here. The detailed coordinate points are opened from this page.
    # This avoids the page looking duplicated when a pipeline has many GPX points.
    pipelines = (
        Pipeline.objects
        .select_related('main_line')
        .annotate(point_count=Count('points'))
        .filter(point_count__gt=0)
        .order_by('id')
    )
    return render(request, 'pipelines/gps_points_summary.html', {
        'pipelines': pipelines,
        'title': 'GPS Points',
    })


@login_required
def pipeline_gps_points(request, pk):
    pipeline = get_object_or_404(Pipeline, pk=pk)
    points = pipeline.points.select_related('pipeline', 'pipeline__main_line').order_by('sequence')
    return render(request, 'pipelines/gps_points_list.html', {
        'points': points,
        'title': f'GPS Points: {pipeline.name}',
        'pipeline': pipeline,
    })


@login_required
def pipeline_create(request):
    form = PipelineForm(request.POST or None)
    if form.is_valid():
        form.save()
        messages.success(request, 'Pipeline saved successfully.')
        return redirect('pipeline_list')
    return render(request, 'pipelines/pipeline_form.html', {'form': form, 'title': 'New Pipeline'})



@login_required
def import_pipelines(request):
    form = PipelineImportForm(request.POST or None, request.FILES or None)
    if form.is_valid():
        uploaded_file = form.cleaned_data['pipeline_file']
        update_existing = form.cleaned_data['update_existing']
        try:
            rows = _parse_pipeline_csv(uploaded_file)
        except Exception as exc:
            messages.error(request, f'Could not read pipeline CSV file: {exc}')
            return render(request, 'pipelines/import_pipelines.html', {'form': form})

        if not rows:
            messages.error(request, 'No valid pipelines found. CSV must include a name column.')
            return render(request, 'pipelines/import_pipelines.html', {'form': form})

        created = 0
        updated = 0
        skipped = 0
        for row in rows:
            main_line = None
            if row['main_line']:
                main_line, _ = MainLine.objects.get_or_create(name=row['main_line'])

            xaafad = None
            if row['xaafad']:
                xaafad, _ = Xaafad.objects.get_or_create(name=row['xaafad'])

            defaults = {
                'description': row['description'],
                'main_line': main_line,
                'xaafad': xaafad,
                'length': row['length'],
                'register_date': row['register_date'],
                'status': row['status'],
            }
            if update_existing:
                _, was_created = Pipeline.objects.update_or_create(name=row['name'], defaults=defaults)
                if was_created:
                    created += 1
                else:
                    updated += 1
            else:
                if Pipeline.objects.filter(name=row['name']).exists():
                    skipped += 1
                    continue
                Pipeline.objects.create(name=row['name'], **defaults)
                created += 1

        messages.success(request, f'Pipeline import finished. Created: {created}, Updated: {updated}, Skipped: {skipped}.')
        return _redirect_to_last_page('pipeline_list')

    return render(request, 'pipelines/import_pipelines.html', {'form': form})

@login_required
def point_list(request):
    points = Point.objects.select_related('main_line').annotate(gps_count=Count('gps_points')).order_by('main_line__name', 'name')
    return render(request, 'pipelines/point_list.html', {
        'points': points,
        'title': 'Points',
    })


@login_required
def point_item_create(request):
    form = PointForm(request.POST or None)
    if form.is_valid():
        form.save()
        messages.success(request, 'Point created successfully.')
        return redirect('point_list')
    return render(request, 'pipelines/point_form.html', {
        'form': form,
        'title': 'New Point',
    })


@login_required
def point_update(request, pk):
    point = get_object_or_404(Point, pk=pk)
    form = PointForm(request.POST or None, instance=point)
    if form.is_valid():
        form.save()
        messages.success(request, 'Point updated successfully.')
        return redirect('point_list')
    return render(request, 'pipelines/point_form.html', {
        'form': form,
        'point': point,
        'title': f'Edit Point: {point.name}',
    })


@login_required
def point_gps_list(request):
    gps_points = PointGPS.objects.select_related('point').order_by('point__name', 'sequence')
    return render(request, 'pipelines/point_gps_list.html', {
        'gps_points': gps_points,
        'title': 'Point GPS Points',
    })


@login_required
def point_gps_create(request):
    form = PointGPSForm(request.POST or None)
    if form.is_valid():
        gps = form.save(commit=False)
        gps.captured_by = request.user if request.user.is_authenticated else None
        gps.captured_at = timezone.now()
        gps.save()
        messages.success(request, 'Point GPS saved successfully.')
        return redirect('point_gps_list')
    return render(request, 'pipelines/point_gps_form.html', {
        'form': form,
        'title': 'New Point GPS',
    })


@login_required
def point_gps_update(request, pk):
    gps = get_object_or_404(PointGPS, pk=pk)
    form = PointGPSForm(request.POST or None, instance=gps)
    if form.is_valid():
        gps = form.save(commit=False)
        gps.captured_by = request.user if request.user.is_authenticated else gps.captured_by
        gps.captured_at = gps.captured_at or timezone.now()
        gps.save()
        messages.success(request, 'Point GPS updated successfully.')
        return redirect('point_gps_list')
    return render(request, 'pipelines/point_gps_form.html', {
        'form': form,
        'gps': gps,
        'title': f'Edit Point GPS: {gps.point.name}',
    })


@login_required
def borehole_list(request):
    boreholes = Borehole.objects.all().order_by('name')
    return render(request, 'pipelines/borehole_list.html', {
        'boreholes': boreholes,
        'title': 'Boreholes',
    })


@login_required
def borehole_create(request):
    form = BoreholeForm(request.POST or None)
    if form.is_valid():
        form.save()
        messages.success(request, 'Borehole created successfully.')
        return redirect('borehole_list')
    return render(request, 'pipelines/borehole_form.html', {
        'form': form,
        'title': 'New Borehole',
    })


@login_required
def borehole_update(request, pk):
    borehole = get_object_or_404(Borehole, pk=pk)
    form = BoreholeForm(request.POST or None, instance=borehole)
    if form.is_valid():
        form.save()
        messages.success(request, 'Borehole updated successfully.')
        return redirect('borehole_list')
    return render(request, 'pipelines/borehole_form.html', {
        'form': form,
        'borehole': borehole,
        'title': f'Edit Borehole: {borehole.name}',
    })



@login_required
def borehole_gps_list(request):
    boreholes = (
        Borehole.objects
        .exclude(latitude__isnull=True)
        .exclude(longitude__isnull=True)
        .order_by('name')
    )
    return render(request, 'pipelines/borehole_gps_list.html', {
        'boreholes': boreholes,
        'title': 'Borehole GPS Points',
    })


@login_required
def borehole_gps_update(request, pk):
    borehole = get_object_or_404(Borehole, pk=pk)
    initial = {
        'borehole': borehole,
        'latitude': borehole.latitude,
        'longitude': borehole.longitude,
        'accuracy': borehole.accuracy,
        'sequence': borehole.sequence,
    }
    form = BoreholeGPSPointForm(request.POST or None, initial=initial)
    if request.method == 'POST' and form.is_valid():
        selected_borehole = form.cleaned_data['borehole']
        selected_borehole.latitude = form.cleaned_data['latitude']
        selected_borehole.longitude = form.cleaned_data['longitude']
        selected_borehole.accuracy = form.cleaned_data.get('accuracy')
        selected_borehole.sequence = form.cleaned_data.get('sequence') or 1
        selected_borehole.captured_by = request.user if request.user.is_authenticated else None
        selected_borehole.captured_at = timezone.now()
        selected_borehole.save()
        messages.success(request, f'GPS point updated for borehole: {selected_borehole.name}.')
        return redirect('borehole_gps_list')
    return render(request, 'pipelines/gps_point_form.html', {
        'form': form,
        'title': f'Edit GPS Point: {borehole.name}',
        'editing_gps': True,
    })


@login_required
def point_create(request):
    form = BoreholeGPSPointForm(request.POST or None)
    if form.is_valid():
        borehole = form.cleaned_data['borehole']
        borehole.latitude = form.cleaned_data['latitude']
        borehole.longitude = form.cleaned_data['longitude']
        borehole.accuracy = form.cleaned_data.get('accuracy')
        borehole.sequence = form.cleaned_data.get('sequence') or 1
        borehole.captured_by = request.user if request.user.is_authenticated else None
        borehole.captured_at = timezone.now()
        borehole.save()
        messages.success(request, f'GPS point saved for borehole: {borehole.name}.')
        return redirect('borehole_gps_list')
    return render(request, 'pipelines/gps_point_form.html', {'form': form})




def _parse_named_gps_import(uploaded_file, default_accuracy):
    """Parse CSV or GPX GPS points for Boreholes/Points.

    CSV columns supported: name, latitude/lat, longitude/lon/lng, accuracy, sequence, description.
    GPX waypoints use the waypoint <name>. Track/route points fall back to the GPX filename.
    """
    filename = getattr(uploaded_file, 'name', 'gps_import')
    default_accuracy = default_accuracy or Decimal('5')

    def make_record(name, lat, lon, accuracy=None, sequence=None, description=''):
        name = str(name or '').strip() or _clean_source_name(filename) or 'Imported GPS'
        if lat in (None, '') or lon in (None, ''):
            return None
        try:
            lat_dec = Decimal(str(lat).strip())
            lon_dec = Decimal(str(lon).strip())
        except Exception:
            return None
        try:
            seq = int(str(sequence).strip()) if sequence not in (None, '') else None
        except Exception:
            seq = None
        return {
            'name': name,
            'latitude': lat_dec,
            'longitude': lon_dec,
            'accuracy': _decimal_or_none(accuracy) or default_accuracy,
            'sequence': seq,
            'description': str(description or '').strip(),
            'main_line': '',
        }

    if filename.lower().endswith('.csv'):
        text = _read_uploaded_text(uploaded_file)
        reader = csv.DictReader(io.StringIO(text))
        if not reader.fieldnames:
            raise ValueError('CSV file has no header row.')
        rows = []
        auto_sequence = 1
        for raw_row in reader:
            row = {str(k).strip().lower(): v for k, v in raw_row.items() if k is not None}
            rec = make_record(
                _pick(row, ['name', 'borehole', 'borehole_name', 'point', 'point_name']),
                _pick(row, ['latitude', 'lat']),
                _pick(row, ['longitude', 'lon', 'lng']),
                _pick(row, ['accuracy', 'accuracy_m', 'accuracy meters', 'hdop']),
                _pick(row, ['sequence', 'seq', 'order', 'point_no']),
                _pick(row, ['description', 'desc', 'details']),
            )
            if rec:
                rec['sequence'] = rec['sequence'] or auto_sequence
                rec['main_line'] = str(_pick(row, ['main_line', 'main line', 'mainline', 'main']) or '').strip()
                rows.append(rec)
                auto_sequence += 1
        return rows

    data = uploaded_file.read()
    root = ET.fromstring(data)
    records = []
    seq = 1
    current_track_name = _clean_source_name(filename)

    for elem in root.iter():
        tag = elem.tag.split('}', 1)[-1].lower()
        if tag in ('trk', 'rte'):
            gpx_name = _child_text_without_namespace(elem, 'name')
            if gpx_name:
                current_track_name = gpx_name
        if tag not in ('wpt', 'trkpt', 'rtept'):
            continue
        lat = elem.attrib.get('lat')
        lon = elem.attrib.get('lon')
        name = _child_text_without_namespace(elem, 'name') or current_track_name or _clean_source_name(filename)
        description = _child_text_without_namespace(elem, 'desc') or _child_text_without_namespace(elem, 'description')
        accuracy = _child_text_without_namespace(elem, 'hdop') or default_accuracy
        rec = make_record(name, lat, lon, accuracy, seq, description)
        if rec:
            rec['main_line'] = _main_line_from_pipeline_name(name, current_track_name, filename)
            records.append(rec)
            seq += 1
    return records


@login_required
def import_borehole_gps(request):
    form = SimpleGPSImportForm(request.POST or None, request.FILES or None)
    if form.is_valid():
        uploaded_file = form.cleaned_data['gps_file']
        default_accuracy = form.cleaned_data.get('default_accuracy') or Decimal('5')
        try:
            records = _parse_named_gps_import(uploaded_file, default_accuracy)
        except Exception as exc:
            messages.error(request, f'Could not import GPS file: {exc}')
            return render(request, 'pipelines/import_entity_gps.html', {
                'form': form,
                'title': 'Import Borehole GPS',
                'back_url_name': 'borehole_list',
                'entity_name': 'Borehole',
            })
        if not records:
            messages.error(request, 'No valid GPS records found.')
            return redirect('import_borehole_gps')

        created = 0
        updated = 0
        for rec in records:
            defaults = {
                'description': rec.get('description', ''),
                'latitude': rec['latitude'],
                'longitude': rec['longitude'],
                'accuracy': rec['accuracy'],
                'sequence': rec.get('sequence') or 1,
                'captured_by': request.user if request.user.is_authenticated else None,
                'captured_at': timezone.now(),
            }
            obj, was_created = Borehole.objects.update_or_create(name=rec['name'], defaults=defaults)
            if was_created:
                created += 1
            else:
                updated += 1
        messages.success(request, f'Borehole GPS import finished. Created: {created}, Updated: {updated}.')
        return _redirect_to_last_page('borehole_list')
    return render(request, 'pipelines/import_entity_gps.html', {
        'form': form,
        'title': 'Import Borehole GPS',
        'back_url_name': 'borehole_list',
        'entity_name': 'Borehole',
    })


@login_required
def import_point_gps(request):
    form = SimpleGPSImportForm(request.POST or None, request.FILES or None)
    if form.is_valid():
        uploaded_file = form.cleaned_data['gps_file']
        default_accuracy = form.cleaned_data.get('default_accuracy') or Decimal('5')
        try:
            records = _parse_named_gps_import(uploaded_file, default_accuracy)
        except Exception as exc:
            messages.error(request, f'Could not import GPS file: {exc}')
            return render(request, 'pipelines/import_entity_gps.html', {
                'form': form,
                'title': 'Import Point GPS',
                'back_url_name': 'point_list',
                'entity_name': 'Point',
            })
        if not records:
            messages.error(request, 'No valid GPS records found.')
            return redirect('import_point_gps')

        created = 0
        updated = 0
        gps_saved = 0
        for rec in records:
            main_line = None
            main_line_name = str(rec.get('main_line') or '').strip()
            if main_line_name:
                main_line, _ = MainLine.objects.get_or_create(name=main_line_name)

            point_defaults = {'description': rec.get('description', ''), 'main_line': main_line}
            point, was_created = Point.objects.get_or_create(name=rec['name'], defaults=point_defaults)
            if was_created:
                created += 1
            else:
                updated += 1
                changed_fields = []
                if rec.get('description') and point.description != rec['description']:
                    point.description = rec['description']
                    changed_fields.append('description')
                if main_line and point.main_line_id != main_line.id:
                    point.main_line = main_line
                    changed_fields.append('main_line')
                if changed_fields:
                    changed_fields.append('updated_at')
                    point.save(update_fields=changed_fields)
            PointGPS.objects.update_or_create(
                point=point,
                sequence=rec.get('sequence') or 1,
                defaults={
                    'latitude': rec['latitude'],
                    'longitude': rec['longitude'],
                    'accuracy': rec['accuracy'],
                    'captured_by': request.user if request.user.is_authenticated else None,
                    'captured_at': timezone.now(),
                }
            )
            gps_saved += 1
        messages.success(request, f'Point GPS import finished. Points created: {created}, Points updated: {updated}, GPS records saved: {gps_saved}.')
        return _redirect_to_last_page('point_list')
    return render(request, 'pipelines/import_entity_gps.html', {
        'form': form,
        'title': 'Import Point GPS',
        'back_url_name': 'point_list',
        'entity_name': 'Point',
    })


@login_required
def issue_create(request):
    form = PipelineIssueForm(request.POST or None, request.FILES or None)
    if form.is_valid():
        issue = form.save(commit=False)
        if request.user.is_authenticated:
            issue.reported_by = request.user
        issue.save()
        messages.success(request, 'Issue reported successfully.')
        return redirect('pipeline_map')
    return render(request, 'pipelines/issue_form.html', {'form': form})


@login_required
def maintenance_create(request):
    form = MaintenanceTaskForm(request.POST or None)
    if form.is_valid():
        form.save()
        messages.success(request, 'Maintenance task saved successfully.')
        return redirect('dashboard')
    return render(request, 'pipelines/form.html', {'form': form, 'title': 'New Maintenance Task'})



def _dedupe_imported_points(points):
    """Remove duplicate GPX coordinates while keeping the original GPX order."""
    cleaned = []
    seen = set()
    for point in points:
        key = (str(point['latitude'].quantize(Decimal('0.0000001'))), str(point['longitude'].quantize(Decimal('0.0000001'))))
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(point)
    return cleaned

def _pipeline_lookup_candidates(pipeline_name, uploaded_file_name):
    """Return possible existing names/descriptions for the same imported GPX line."""
    base_name = _clean_source_name(uploaded_file_name)
    candidates = [pipeline_name, base_name]
    if base_name:
        candidates.extend([
            base_name.replace('_', ' '),
            base_name.replace('_', '/'),
            base_name.replace('-', ' '),
        ])
    cleaned = []
    seen = set()
    for value in candidates:
        value = str(value or '').strip()
        key = value.lower()
        if value and key not in seen:
            cleaned.append(value)
            seen.add(key)
    return cleaned


def _find_existing_pipeline_for_import(pipeline_name, main_line, uploaded_file_name):
    """Find an existing pipeline that represents the same GPX route.

    This prevents duplicated rows when the same GPX file or the same line is
    imported again later. It checks the normalized name first, then older
    filename-based names/descriptions from previous imports.
    """
    candidates = _pipeline_lookup_candidates(pipeline_name, uploaded_file_name)

    query = Pipeline.objects.filter(name__iexact=pipeline_name)
    if main_line:
        exact = query.filter(main_line=main_line).first()
        if exact:
            return exact
    exact = query.first()
    if exact:
        return exact

    for value in candidates:
        found = Pipeline.objects.filter(name__iexact=value).first()
        if found:
            return found
        found = Pipeline.objects.filter(description__iexact=value).first()
        if found:
            return found
    return None


def _unique_pipeline_name(base_name):
    """Create a safe unique copy name when the user chooses Create new line."""
    base_name = str(base_name or 'Imported GPX Pipeline').strip()
    if not Pipeline.objects.filter(name__iexact=base_name).exists():
        return base_name
    counter = 2
    while True:
        candidate = f'{base_name} ({counter})'
        if not Pipeline.objects.filter(name__iexact=candidate).exists():
            return candidate
        counter += 1


@login_required
def import_gps_route(request):
    form = GPSImportForm(request.POST or None, request.FILES or None)
    if form.is_valid():
        uploaded_file = form.cleaned_data['gps_file']
        default_accuracy = form.cleaned_data['default_accuracy'] or Decimal('5')
        import_mode = form.cleaned_data.get('import_mode') or 'replace'

        try:
            imported_points = _dedupe_imported_points(_parse_gpx_points(uploaded_file, default_accuracy))
        except Exception as exc:
            messages.error(request, f'{uploaded_file.name}: {exc}')
            return render(request, 'pipelines/import_gps.html', {'form': form})

        if not imported_points:
            messages.error(request, 'No GPX points were imported. Please check that the selected GPX file contains track points, route points, or waypoints.')
            return render(request, 'pipelines/import_gps.html', {'form': form})

        pipeline_name, main_line_code = _normalized_pipeline_identity(uploaded_file.name, uploaded_file.name, uploaded_file.name)
        main_line = None
        if main_line_code:
            main_line, _ = MainLine.objects.get_or_create(name=main_line_code)

        description = _clean_source_name(uploaded_file.name)

        existing_pipeline = _find_existing_pipeline_for_import(pipeline_name, main_line, uploaded_file.name)
        created = False

        if import_mode == 'new':
            # Create a separate copy only when the user explicitly requests it.
            pipeline_obj = Pipeline.objects.create(
                name=_unique_pipeline_name(pipeline_name),
                description=description,
                main_line=main_line,
                length=Decimal('0'),
                register_date=timezone.localdate(),
                status='active',
            )
            start_sequence = 1
            action_text = 'created as a new line'
            created = True
        elif existing_pipeline:
            pipeline_obj = existing_pipeline
            changed_fields = []
            if pipeline_obj.name != pipeline_name:
                pipeline_obj.name = pipeline_name
                changed_fields.append('name')
            if description and pipeline_obj.description != description:
                pipeline_obj.description = description
                changed_fields.append('description')
            if main_line and pipeline_obj.main_line_id != main_line.id:
                pipeline_obj.main_line = main_line
                changed_fields.append('main_line')
            if changed_fields:
                pipeline_obj.save(update_fields=changed_fields)

            if import_mode == 'append':
                start_sequence = (pipeline_obj.points.aggregate(Max('sequence'))['sequence__max'] or 0) + 1
                action_text = 'updated by appending new GPS points'
            else:
                # Recommended default: replace old geometry to avoid duplicate/overlapping GPX routes.
                pipeline_obj.points.all().delete()
                start_sequence = 1
                action_text = 'updated by replacing old GPS points'
        else:
            pipeline_obj = Pipeline.objects.create(
                name=pipeline_name,
                description=description,
                main_line=main_line,
                length=Decimal('0'),
                register_date=timezone.localdate(),
                status='active',
            )
            start_sequence = 1
            action_text = 'created'
            created = True

        objects = []
        for index, point in enumerate(imported_points, start=start_sequence):
            # Preserve segment gaps from the parser when replacing/creating.
            # When appending, shift GPX sequence numbers so they continue after old points.
            if import_mode == 'append':
                sequence = start_sequence + index - start_sequence
            else:
                sequence = point.get('sequence') or index

            objects.append(PipelinePoint(
                pipeline=pipeline_obj,
                point_name=f'Imported GPX point from {uploaded_file.name}',
                latitude=point['latitude'],
                longitude=point['longitude'],
                accuracy=point['accuracy'],
                sequence=sequence,
                captured_by=request.user if request.user.is_authenticated else None,
            ))
        PipelinePoint.objects.bulk_create(objects)

        length_m = _update_pipeline_length_from_points(pipeline_obj)

        messages.success(
            request,
            f'GPX imported successfully. Pipeline {action_text}: {pipeline_obj.name}. GPS points imported: {len(objects)}. Length updated automatically: {length_m} meters.'
        )
        return _redirect_to_last_page('pipeline_list')

    return render(request, 'pipelines/import_gps.html', {'form': form})

@login_required
def pipeline_label_offset_config(request):
    return redirect("map_style_config")

def _line_label_display_name(pipeline):
    name = (getattr(pipeline, "name", "") or "").strip()
    if "/" in name:
        parts = [p for p in name.split("/") if p]
        if len(parts) >= 2 and parts[0].upper().startswith("M"):
            return "/".join(parts[1:]).upper()
    parts = [p for p in re.split(r"[_\-\s]+", name) if p]
    for i, part in enumerate(parts):
        if re.fullmatch(r"L\d+", part, flags=re.I):
            label_parts = [part.upper()]
            if i + 1 < len(parts) and re.fullmatch(r"[A-Z]", parts[i + 1], flags=re.I):
                label_parts.append(parts[i + 1].upper())
            return "/".join(label_parts)
    return name


def _line_full_display_name(pipeline):
    """Return one clean display name for the selected line.

    Examples:
    - main line M1 + subline L1 -> M1/L1
    - stored name M1/L1 -> M1/L1, not M1/M1/L1
    - main-line-only pipeline M1 -> M1, not M1/M1
    """
    if not pipeline:
        return ""
    name = (getattr(pipeline, "name", "") or "").strip()
    main_name = (getattr(getattr(pipeline, "main_line", None), "name", "") or "").strip()
    short_name = _line_label_display_name(pipeline).strip()

    if name and "/" in name and re.match(r"^M\d+/", name, flags=re.I):
        return name.upper()
    if short_name and re.fullmatch(r"M\d+", short_name, flags=re.I):
        return short_name.upper()
    if main_name and short_name:
        return f"{main_name}/{short_name}"
    return short_name or name

