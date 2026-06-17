from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('pipelines', '0010_mapstyle_borehole_point_markers'),
    ]

    operations = [
        migrations.AddField(
            model_name='pipeline',
            name='map_label_font_size',
            field=models.PositiveIntegerField(blank=True, help_text='Line-specific label font size. Empty uses global setting.', null=True),
        ),
        migrations.AddField(
            model_name='pipeline',
            name='map_label_text_color',
            field=models.CharField(blank=True, help_text='Line-specific label text color. Empty uses global setting.', max_length=20),
        ),
        migrations.AddField(
            model_name='pipeline',
            name='map_label_background_color',
            field=models.CharField(blank=True, help_text='Line-specific label background color. Empty uses global setting.', max_length=20),
        ),
        migrations.AddField(
            model_name='pipeline',
            name='map_label_background_opacity',
            field=models.DecimalField(blank=True, decimal_places=2, help_text='Line-specific label background opacity. Empty uses global setting.', max_digits=3, null=True),
        ),
        migrations.AddField(
            model_name='pipeline',
            name='map_line_color',
            field=models.CharField(blank=True, help_text='Line-specific pipeline line color. Empty uses status/global color.', max_length=20),
        ),
        migrations.AddField(
            model_name='pipeline',
            name='map_line_weight',
            field=models.PositiveIntegerField(blank=True, help_text='Line-specific pipeline line thickness. Empty uses global setting.', null=True),
        ),
        migrations.AddField(
            model_name='pipeline',
            name='map_gps_point_color',
            field=models.CharField(blank=True, help_text='Line-specific pipeline GPS point color. Empty uses global setting.', max_length=20),
        ),
        migrations.AddField(
            model_name='pipeline',
            name='map_gps_point_radius',
            field=models.PositiveIntegerField(blank=True, help_text='Line-specific GPS point size. Empty uses global setting.', null=True),
        ),
    ]
