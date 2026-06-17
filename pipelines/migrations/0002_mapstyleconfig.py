# Generated for map style configuration
from decimal import Decimal
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('pipelines', '0001_initial'),
    ]

    operations = [
        migrations.CreateModel(
            name='MapStyleConfig',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('name', models.CharField(default='Default Map Style', max_length=60)),
                ('label_font_size', models.PositiveIntegerField(default=9, help_text='Pipeline name label font size in pixels')),
                ('label_text_color', models.CharField(default='#0f766e', max_length=20)),
                ('label_background_color', models.CharField(default='#ffffff', max_length=20)),
                ('label_background_opacity', models.DecimalField(decimal_places=2, default=Decimal('0.58'), max_digits=3)),
                ('active_line_color', models.CharField(default='#2563eb', max_length=20)),
                ('maintenance_line_color', models.CharField(default='#f59e0b', max_length=20)),
                ('damaged_line_color', models.CharField(default='#dc2626', max_length=20)),
                ('inactive_line_color', models.CharField(default='#64748b', max_length=20)),
                ('line_weight', models.PositiveIntegerField(default=5, help_text='Pipeline line thickness')),
                ('gps_point_color', models.CharField(default='#0f766e', max_length=20)),
                ('gps_point_radius', models.PositiveIntegerField(default=3)),
                ('issue_color', models.CharField(default='#dc2626', max_length=20)),
                ('updated_at', models.DateTimeField(auto_now=True)),
            ],
            options={
                'verbose_name': 'Map Style Configuration',
                'verbose_name_plural': 'Map Style Configuration',
            },
        ),
    ]
